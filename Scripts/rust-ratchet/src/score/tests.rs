use super::*;

#[test]
fn owners_keep_methods_nested_functions_and_named_closures_distinct() {
    let file = measure(
        r#"
        mod api {
            fn send() {
                fn send() { if x {} }
                let receive = || if x { 1 } else { 2 };
                let push = || 3;
            }
            impl A { fn send(&self) {} }
            impl B { fn send(&self) {} }
            impl Port for A { fn send(&self) {} }
            trait Port {
                fn send(&self) {}
                fn required(&self);
            }
        }
    "#,
    )
    .unwrap();
    let names: Vec<_> = file.functions.iter().map(|f| f.name.as_str()).collect();
    assert_eq!(
        names,
        [
            "api::send",
            "api::send::send",
            "api::send::receive::{closure}",
            "api::send::push::{closure}",
            "api::<A>::send",
            "api::<B>::send",
            "api::<A as Port>::send",
            "api::trait Port::send",
        ]
    );
    assert_eq!(file.functions[0].metrics.cyclomatic, 1);
    assert_eq!(file.functions[1].metrics.cyclomatic, 2);
    assert_eq!(file.functions[2].metrics.cognitive, 2);
}

#[test]
fn decisions_nesting_boolean_runs_and_early_returns_have_explicit_weights() {
    let cases = [
        ("if a && b && c || d {}", 5, 3),
        ("if a { if b {} } else if c {} else {}", 4, 5),
        ("for x in xs { while next() { loop { break; } } }", 4, 6),
        ("match q { 1 if ok => {}, 2 => {}, _ => {} }", 4, 2),
        ("let Some(x) = read()? else { return; };", 3, 1),
        ("if a { let Some(x) = x else { return; }; }", 3, 3),
        ("assert!(a || b || c);", 3, 1),
        (r#"let s = "if a { while x {} }"; /* && */"#, 1, 0),
    ];
    for (source, cyclomatic, cognitive) in cases {
        let file = measure(&format!("fn a() {{ {source} }}")).unwrap();
        let m = file.functions[0].metrics;
        assert_eq!(
            (m.cyclomatic, m.cognitive),
            (cyclomatic, cognitive),
            "{source}"
        );
    }
}

#[test]
fn cfg_alternatives_and_opaque_macros_are_visible_without_expanding_code() {
    let file = measure(
        r#"
        #[cfg(windows)] fn platform() {}
        #[cfg(unix)] fn platform() {}
        fn with_macro() {
            dispatch!(a => b, _ => c);
            assert_eq!(if x { a } else { b }, c);
        }
    "#,
    )
    .unwrap();
    assert_ne!(file.functions[0].name, file.functions[1].name);
    assert_eq!(file.functions[2].metrics.cyclomatic, 2);
    assert_eq!(file.opaque_macros, 1);
}
