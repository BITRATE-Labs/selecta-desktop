//! My computers commands and the cancellable jobs they start.
use super::*;

impl Desk {
    /// `{"cmd":"computers","action":...}`. `join` and `browse` block and take
    /// a `job` name of the caller's choice for `stop`.
    pub(in crate::desk) fn computers_request(self: &Arc<Self>, v: &Value) -> Result<Value> {
        match v["action"].as_str() {
            Some(action) if action.starts_with("browser_") => {
                return self.browser_request(action, v);
            }
            Some("view") => return self.computers_view(),
            Some(action @ ("offer" | "cancel_offer" | "decide" | "remove")) => {
                self.pairing_request(action, v)?
            }
            _ => return self.listing_request(v),
        }
        Ok(Value::Null)
    }

    fn pairing_request(self: &Arc<Self>, action: &str, v: &Value) -> Result<()> {
        match action {
            "offer" => self.offer_library()?,
            "cancel_offer" => {
                self.computers.offer.lock().take();
            }
            "decide" => self
                .computers
                .offer
                .lock()
                .as_ref()
                .context("Make a new code")?
                .decide(field(v, "accept")?)?,
            "remove" => self.remove_computer(&field::<String>(v, "id")?)?,
            _ => bail!("Unknown computers action"),
        }
        Ok(())
    }

    fn listing_request(self: &Arc<Self>, v: &Value) -> Result<Value> {
        let text = |name: &str| field::<String>(v, name);
        match v["action"].as_str() {
            Some("stop") => {
                if let Some(stop) = self.computers.jobs.lock().get_mut(&text("job")?) {
                    *stop = true;
                }
            }
            Some("watch") => {
                let ids: HashSet<String> = field(v, "ids")?;
                let before = std::mem::replace(&mut *self.computers.shown.lock(), ids.clone());
                for id in ids.difference(&before) {
                    self.wake_link(id);
                }
            }
            Some("saved") => {
                let id = text("id")?;
                self.computer(&id)?;
                return Ok(json!({"list":self.saved_listing(&id),"busy":self.in_a_set()}));
            }
            Some("join") => {
                return self.job(&text("job")?, |current| {
                    Ok(json!(self.join_library(&text("code")?, current)?))
                });
            }
            Some("browse") => {
                return self.job(&text("job")?, |current| {
                    Ok(json!(self.browse_computer(&text("id")?, current)?))
                });
            }
            _ => bail!("Unknown computers action"),
        }
        Ok(Value::Null)
    }

    /// Run blocking work that `stop` ends.
    fn job<T>(&self, name: &str, work: impl FnOnce(&dyn Fn() -> bool) -> Result<T>) -> Result<T> {
        {
            let mut jobs = self.computers.jobs.lock();
            ensure!(!jobs.contains_key(name), "Already started");
            jobs.insert(name.into(), false);
        }
        let result = work(&|| self.computers.jobs.lock().get(name) == Some(&false));
        self.computers.jobs.lock().remove(name);
        result
    }

    pub(in crate::desk) fn computers_view(&self) -> Result<Value> {
        read_book(&self.root)?;
        let list = self.linked_computers();
        let offer = self
            .computers
            .offer
            .lock()
            .as_ref()
            .map(|o| json!({"code":o.code,"seconds":o.seconds_left(),"pairing":o.state()}));
        let (tracks, rows, long) = self.waiting_notes();
        Ok(
            json!({"computers":list,"offer":offer,"waitingTracks":tracks,"waitingRows":rows,"longLists":long.len(),"longListNames":long}),
        )
    }
    /// Show a new one-time code. An earlier one stops working.
    pub(in crate::desk) fn offer_library(self: &Arc<Self>) -> Result<()> {
        let weak = Arc::downgrade(self);
        let offer = Offer::open(&my_name(), move |name, secret| {
            let desk = weak.upgrade().context("Selecta is closing")?;
            desk.link_computer(name, secret, true)
        })?;
        *self.computers.offer.lock() = Some(offer);
        Ok(())
    }
    /// Type the other computer's code. Blocks until it answers. Returns the
    /// name.
    pub(in crate::desk) fn join_library(
        self: &Arc<Self>,
        code: &str,
        current: &dyn Fn() -> bool,
    ) -> Result<String> {
        pair(
            code,
            &my_name(),
            &|name, secret| self.link_computer(name, secret, false),
            &|secret| {
                let _ = self.drop_computer(|c| c.secret == *secret, true);
            },
            current,
        )
    }
}
