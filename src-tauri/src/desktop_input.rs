//! Keep the system text editor menu, including localized commands and
//! spelling suggestions. The desk owns context menus everywhere else.
use tauri::WebviewWindow;
use webview2_com::{
    ContextMenuRequestedEventHandler,
    Microsoft::Web::WebView2::Win32::{
        ICoreWebView2, ICoreWebView2_11, ICoreWebView2ContextMenuRequestedEventArgs,
        ICoreWebView2Settings4,
    },
    take_pwstr,
};
use windows::core::{BOOL, Interface, PWSTR, Result};

fn edit_command(name: &str, editable: bool) -> bool {
    name == "copy"
        || (editable
            && matches!(
                name,
                "undo"
                    | "redo"
                    | "cut"
                    | "paste"
                    | "pasteAsPlainText"
                    | "pasteWithoutFormatting"
                    | "delete"
                    | "selectAll"
                    | "spellCheck"
                    | "emoji"
            ))
}

fn edit_menu(args: &ICoreWebView2ContextMenuRequestedEventArgs) -> Result<()> {
    unsafe {
        let target = args.ContextMenuTarget()?;
        let mut editable = BOOL::default();
        let mut selected = BOOL::default();
        target.IsEditable(&mut editable)?;
        target.HasSelection(&mut selected)?;
        if !editable.as_bool() && !selected.as_bool() {
            return args.SetHandled(true);
        }
        let menu = args.MenuItems()?;
        let mut count = 0;
        menu.Count(&mut count)?;
        let mut visible = false;
        for index in (0..count).rev() {
            let item = menu.GetValueAtIndex(index)?;
            let mut name = PWSTR::null();
            item.Name(&mut name)?;
            if edit_command(&take_pwstr(name), editable.as_bool()) {
                visible = true;
            } else {
                menu.RemoveValueAtIndex(index)?;
            }
        }
        args.SetHandled(!visible)
    }
}

fn install(core: &ICoreWebView2) -> Result<()> {
    let menu = ContextMenuRequestedEventHandler::create(Box::new(|_, args| {
        if let Some(args) = args {
            edit_menu(&args)?;
        }
        Ok(())
    }));
    let mut token = 0;
    // The main WebView and its one listener have the same lifetime.
    unsafe {
        core.cast::<ICoreWebView2_11>()?
            .add_ContextMenuRequested(&menu, &mut token)
    }
}

fn report(core: &ICoreWebView2, menus: bool) -> Result<()> {
    unsafe {
        let settings = core.Settings()?.cast::<ICoreWebView2Settings4>()?;
        let (mut keys, mut tools, mut autofill) =
            (BOOL::default(), BOOL::default(), BOOL::default());
        settings.AreBrowserAcceleratorKeysEnabled(&mut keys)?;
        settings.AreDevToolsEnabled(&mut tools)?;
        settings.IsGeneralAutofillEnabled(&mut autofill)?;
        selecta_room::logs::line(&format!(
            "desktop input: browser keys {}, devtools {}, autofill {}, edit menus {menus}",
            keys.as_bool(),
            tools.as_bool(),
            autofill.as_bool()
        ));
        Ok(())
    }
}

pub fn attach(w: &WebviewWindow, trial: bool) -> tauri::Result<()> {
    w.with_webview(move |platform| unsafe {
        let Ok(core) = platform.controller().CoreWebView2() else {
            return;
        };
        let menus = install(&core).is_ok();
        if trial {
            let _ = report(&core, menus);
        }
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn native_context_menu_keeps_only_text_actions() {
        for cmd in [
            "undo",
            "redo",
            "paste",
            "pasteAsPlainText",
            "cut",
            "selectAll",
            "spellCheck",
        ] {
            assert!(edit_command(cmd, true));
            assert!(!edit_command(cmd, false));
        }
        for editable in [true, false] {
            assert!(edit_command("copy", editable));
            for cmd in [
                "inspectElement",
                "back",
                "reload",
                "copyImage",
                "saveAs",
                "print",
                "searchWebFor",
                "custom",
            ] {
                assert!(!edit_command(cmd, editable));
            }
        }
    }
}
