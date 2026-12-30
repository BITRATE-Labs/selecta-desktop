//! Settings with side effects outside the window.
use super::*;

impl Desk {
    pub(super) fn set_windows_start(self: &Arc<Self>, v: &Value) -> Result<Value> {
        ensure!(
            self.qa.is_empty() && !crate::candidate::active(),
            "Windows startup is disabled for this profile."
        );
        let on = field(v, "on")?;
        crate::tray::start_with_windows(&self.app_dir, on)?;
        if self.start_with_windows.swap(on, Ordering::Relaxed) != on {
            self.preferences.touched("start_with_windows");
        }
        Ok(Value::Null)
    }

    pub(super) fn set_usage(self: &Arc<Self>, v: &Value) -> Result<Value> {
        if self.usage.configure(field(v, "choice")?)? {
            self.preferences.touched("usage_analytics");
        }
        Ok(Value::Null)
    }

    pub(super) fn set_feature(self: &Arc<Self>, v: &Value) -> Result<Value> {
        crate::flags::set(&self.root, &field::<String>(v, "name")?, field(v, "on")?)?;
        Ok(Value::Null)
    }
}
