use anyhow::{Result, anyhow};
use proc_macro2::Span;
use quote::ToTokens;
use serde::Serialize;
use std::collections::BTreeMap;
use syn::spanned::Spanned;
use syn::visit::{self, Visit};
use syn::{BinOp, Expr};

#[derive(Default, Serialize)]
pub struct File {
    pub lines: usize,
    pub functions: Vec<Function>,
    pub opaque_macros: usize,
}

#[derive(Serialize)]
pub struct Function {
    pub name: String,
    pub line: usize,
    pub metrics: Metrics,
}

#[derive(Default, Clone, Copy, Serialize, PartialEq, Eq)]
pub struct Metrics {
    pub lines: usize,
    pub cyclomatic: usize,
    pub cognitive: usize,
}

#[derive(Default)]
struct Scanner {
    file: File,
    scope: Vec<String>,
    ordinals: BTreeMap<String, usize>,
    current: Metrics,
    depth: usize,
}

pub fn measure(text: &str) -> Result<File> {
    let text = text.replace("\r\n", "\n").replace('\r', "\n");
    let ast = syn::parse_file(&text).map_err(|err| {
        let pos = err.span().start();
        anyhow!("{}:{}: {err}", pos.line, pos.column + 1)
    })?;
    let mut scan = Scanner::default();
    scan.file.lines = text.lines().count();
    scan.visit_file(&ast);
    scan.file.functions.sort_by_key(|f| f.line);
    Ok(scan.file)
}

fn named(attrs: &[syn::Attribute], name: impl ToString) -> String {
    let cfg: String = attrs
        .iter()
        .filter(|a| a.path().is_ident("cfg"))
        .map(|a| a.to_token_stream().to_string())
        .collect();
    format!("{cfg}{}", name.to_string())
}

impl Scanner {
    fn scoped(&mut self, name: String, visit: impl FnOnce(&mut Self)) {
        self.scope.push(name);
        visit(self);
        self.scope.pop();
    }

    fn function(
        &mut self,
        mut name: String,
        start: Span,
        end: Span,
        visit: impl FnOnce(&mut Self),
    ) {
        let family = format!("{}::{name}", self.scope.join("::"));
        let ordinal = self.ordinals.entry(family).or_default();
        *ordinal += 1;
        if *ordinal > 1 {
            name.push_str(&format!("#{ordinal}"));
        }
        let line = start.start().line;
        let outer = std::mem::replace(
            &mut self.current,
            Metrics {
                lines: end.end().line.saturating_sub(line) + 1,
                cyclomatic: 1,
                cognitive: 0,
            },
        );
        let depth = std::mem::take(&mut self.depth);
        self.scoped(name, |s| {
            visit(s);
            s.file.functions.push(Function {
                name: s.scope.join("::"),
                line,
                metrics: s.current,
            });
        });
        self.depth = depth;
        self.current = outer;
    }

    fn body(&mut self, attrs: &[syn::Attribute], sig: &syn::Signature, block: &syn::Block) {
        self.function(
            named(attrs, &sig.ident),
            sig.span(),
            block.brace_token.span.close(),
            |s| s.visit_block(block),
        );
    }

    fn nested(&mut self, visit: impl FnOnce(&mut Self)) {
        self.depth += 1;
        visit(self);
        self.depth -= 1;
    }

    fn branch(&mut self, decisions: usize, visit: impl FnOnce(&mut Self)) {
        self.current.cyclomatic += decisions;
        self.current.cognitive += 1 + self.depth;
        self.nested(visit);
    }

    fn condition(&mut self, node: &syn::ExprIf, chained: bool) {
        self.current.cyclomatic += 1;
        self.current.cognitive += if chained { 1 } else { self.depth + 1 };
        self.visit_expr(&node.cond);
        self.nested(|s| s.visit_block(&node.then_branch));
        if let Some((_, other)) = &node.else_branch {
            if let Expr::If(next) = &**other {
                self.condition(next, true);
            } else {
                self.current.cognitive += 1;
                self.nested(|s| s.visit_expr(other));
            }
        }
    }

    fn logic(&mut self, expr: &Expr, last: &mut Option<bool>) {
        match expr {
            Expr::Paren(p) => self.logic(&p.expr, last),
            Expr::Binary(b) if matches!(b.op, BinOp::And(_) | BinOp::Or(_)) => {
                self.logic(&b.left, last);
                let and = matches!(b.op, BinOp::And(_));
                self.current.cyclomatic += 1;
                self.current.cognitive += usize::from(last.replace(and) != Some(and));
                self.logic(&b.right, last);
            }
            _ => self.visit_expr(expr),
        }
    }
}

impl<'ast> Visit<'ast> for Scanner {
    fn visit_item_mod(&mut self, item: &'ast syn::ItemMod) {
        self.scoped(named(&item.attrs, &item.ident), |s| {
            visit::visit_item_mod(s, item)
        });
    }

    fn visit_item_trait(&mut self, item: &'ast syn::ItemTrait) {
        let name = named(&item.attrs, format!("trait {}", item.ident));
        self.scoped(name, |s| visit::visit_item_trait(s, item));
    }

    fn visit_item_impl(&mut self, item: &'ast syn::ItemImpl) {
        let ty = item.self_ty.to_token_stream();
        let owner = match &item.trait_ {
            Some((path, _)) => format!("<{ty} as {}>", path.to_token_stream()),
            None => format!("<{ty}>"),
        };
        self.scoped(named(&item.attrs, owner), |s| {
            visit::visit_item_impl(s, item)
        });
    }

    fn visit_item_fn(&mut self, item: &'ast syn::ItemFn) {
        self.body(&item.attrs, &item.sig, &item.block);
    }

    fn visit_item_const(&mut self, item: &'ast syn::ItemConst) {
        self.scoped(named(&item.attrs, &item.ident), |s| {
            visit::visit_item_const(s, item)
        });
    }

    fn visit_item_static(&mut self, item: &'ast syn::ItemStatic) {
        self.scoped(named(&item.attrs, &item.ident), |s| {
            visit::visit_item_static(s, item)
        });
    }

    fn visit_local(&mut self, local: &'ast syn::Local) {
        if let Some(init) = &local.init
            && matches!(*init.expr, Expr::Closure(_))
            && let syn::Pat::Ident(binding) = &local.pat
        {
            self.scoped(named(&local.attrs, &binding.ident), |s| {
                s.visit_local_init(init)
            });
        } else {
            visit::visit_local(self, local);
        }
    }

    fn visit_trait_item_fn(&mut self, item: &'ast syn::TraitItemFn) {
        if let Some(block) = &item.default {
            self.body(&item.attrs, &item.sig, block);
        }
    }

    fn visit_impl_item_fn(&mut self, item: &'ast syn::ImplItemFn) {
        self.body(&item.attrs, &item.sig, &item.block);
    }

    fn visit_expr_closure(&mut self, expr: &'ast syn::ExprClosure) {
        self.function("{closure}".into(), expr.span(), expr.body.span(), |s| {
            s.visit_expr(&expr.body)
        });
    }

    fn visit_expr_if(&mut self, expr: &'ast syn::ExprIf) {
        self.condition(expr, false);
    }

    fn visit_expr_match(&mut self, expr: &'ast syn::ExprMatch) {
        self.visit_expr(&expr.expr);
        self.branch(expr.arms.len().saturating_sub(1), |s| {
            for arm in &expr.arms {
                s.visit_arm(arm);
            }
        });
    }

    fn visit_pat_guard(&mut self, guard: &'ast syn::PatGuard) {
        self.current.cyclomatic += 1;
        self.current.cognitive += 1;
        visit::visit_pat_guard(self, guard);
    }

    fn visit_expr_loop(&mut self, expr: &'ast syn::ExprLoop) {
        self.branch(1, |s| visit::visit_expr_loop(s, expr));
    }

    fn visit_expr_for_loop(&mut self, expr: &'ast syn::ExprForLoop) {
        self.branch(1, |s| visit::visit_expr_for_loop(s, expr));
    }

    fn visit_expr_while(&mut self, expr: &'ast syn::ExprWhile) {
        self.branch(1, |s| visit::visit_expr_while(s, expr));
    }

    fn visit_local_init(&mut self, init: &'ast syn::LocalInit) {
        self.visit_expr(&init.expr);
        if let Some((_, other)) = &init.diverge {
            self.branch(1, |s| s.visit_expr(other));
        }
    }

    fn visit_expr_try(&mut self, expr: &'ast syn::ExprTry) {
        self.current.cyclomatic += 1;
        visit::visit_expr_try(self, expr);
    }

    fn visit_expr(&mut self, expr: &'ast Expr) {
        if let Expr::Binary(b) = expr
            && matches!(b.op, BinOp::And(_) | BinOp::Or(_))
        {
            self.logic(expr, &mut None);
        } else {
            visit::visit_expr(self, expr);
        }
    }

    fn visit_macro(&mut self, mac: &'ast syn::Macro) {
        let parser = syn::punctuated::Punctuated::<Expr, syn::Token![,]>::parse_terminated;
        match mac.parse_body_with(parser) {
            Ok(args) => {
                for arg in args {
                    self.visit_expr(&arg);
                }
            }
            Err(_) => self.file.opaque_macros += 1,
        }
    }
}

#[cfg(test)]
mod tests;
