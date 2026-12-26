//! PostHog receives only the opt-in counters selected in usage.rs and analytics.rs.
pub(crate) fn post(host: &'static str, body: &[u8]) -> bool {
    if !matches!(host, "us.i.posthog.com" | "eu.i.posthog.com") {
        return false;
    }
    let Ok(target) = url::Url::parse(&format!("https://{host}/i/v0/e/")) else {
        return false;
    };
    crate::https::bytes(&target, Some(body), None, 65536)
        .is_ok_and(|(s, _)| (200..300).contains(&s))
}
