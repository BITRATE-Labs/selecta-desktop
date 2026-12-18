//! List private IPv4 interfaces without opening a connection or a public listener.
use super::*;
pub fn addresses() -> Vec<Ipv4Addr> {
    #[cfg(windows)]
    let mut ips = local();
    #[cfg(not(windows))]
    let mut ips = Vec::new();
    ips.retain(|ip| private(*ip) && !ip.is_loopback());
    ips.sort_by_key(|ip| (ip.is_link_local(), *ip));
    ips.dedup();
    ips.push(Ipv4Addr::LOCALHOST);
    ips
}
#[cfg(windows)]
fn local() -> Vec<Ipv4Addr> {
    use std::mem::{offset_of, size_of};
    use windows_sys::Win32::NetworkManagement::IpHelper::{
        GetIpAddrTable, MIB_IPADDRROW_XP as Row, MIB_IPADDRTABLE as Table,
    };
    let mut size = 0u32;
    // SAFETY: The size query accepts null. Both table and variable length
    // rows are DWORD aligned. Check the allocation bounds before reading
    // the rows. If interfaces change mid-query fall back to manual input.
    unsafe {
        GetIpAddrTable(std::ptr::null_mut(), &mut size, 0);
        if !(size_of::<Table>()..=1024 * 1024).contains(&(size as usize)) {
            return vec![];
        }
        let mut words = vec![0u32; (size as usize).div_ceil(4)];
        let ptr = words.as_mut_ptr().cast::<Table>();
        if GetIpAddrTable(ptr, &mut size, 0) != 0 {
            return vec![];
        }
        let count = (*ptr).dwNumEntries as usize;
        if count > (words.len() * 4 - offset_of!(Table, table)) / size_of::<Row>() {
            return vec![];
        }
        let rows =
            std::slice::from_raw_parts(std::ptr::addr_of!((*ptr).table).cast::<Row>(), count);
        rows.iter()
            .map(|r| Ipv4Addr::from(r.dwAddr.to_ne_bytes()))
            .collect()
    }
}
