//! The native overlay lives entirely on the monitor thread. Only the
//! user-requested live path opens SteamVR. The lab uses a D3D software device.
use super::{HEIGHT, Options, WIDTH};
use anyhow::{Context, Result, bail, ensure};
use sha2::{Digest, Sha256};
use std::{ffi::c_void, fs, os::windows::ffi::OsStrExt, path::Path, ptr::NonNull};

const API_SHA: &str = "5d2ab20db40a68d5042ae52b1caaeabe55e9df09ffe9445ae07e1a3969ef7135";
unsafe extern "C" {
    fn sr_vr_open(path: *const u16, w: u32, h: u32, out: *mut *mut c_void) -> i32;
    fn sr_vr_pose(panel: *mut c_void, pose: *mut f32) -> i32;
    fn sr_vr_place(panel: *mut c_void, pose: *const f32, width: f32) -> i32;
    fn sr_vr_frame(panel: *mut c_void, pixels: *const u8) -> i32;
    fn sr_vr_close(panel: *mut c_void);
    fn sr_vr_check(path: *const u16, w: u32, h: u32, pixels: *const u8) -> i32;
}
fn sdk(root: &Path) -> Result<Vec<u16>> {
    let path = root.join("OpenVR").join("openvr_api.dll");
    let bin = fs::read(&path).context("Keep the OpenVR folder beside Selecta.exe")?;
    ensure!(
        hex::encode(Sha256::digest(bin)) == API_SHA,
        "The OpenVR library differs from this build. Restore it from the test package"
    );
    Ok(path.as_os_str().encode_wide().chain([0]).collect())
}
fn check(code: i32) -> Result<()> {
    match code {
        0 => Ok(()),
        1 => bail!("Cannot open the OpenVR library. Restore the OpenVR folder from the package"),
        2 => bail!("This SteamVR version does not supply the required overlay interfaces"),
        3 => bail!("The headset graphics adapter is unavailable. Check SteamVR and try again"),
        4 => bail!("Look forward with the headset tracking, then try again"),
        5 => bail!("SteamVR closed"),
        6 => bail!("The texture did not match after Direct3D readback"),
        n if n >= 2000 => bail!(
            "SteamVR could not display the panel (overlay error {})",
            n - 2000
        ),
        n => bail!(
            "Start SteamVR with your headset connected, then try again (OpenVR error {})",
            n - 1000
        ),
    }
}
fn size(bytes: &[u8]) -> Result<()> {
    ensure!(
        bytes.len() == WIDTH * HEIGHT * 4,
        "Unexpected monitor frame"
    );
    Ok(())
}
pub(super) fn test_frame(root: &Path, bytes: &[u8]) -> Result<()> {
    size(bytes)?;
    let path = sdk(root)?;
    // Both buffers remain alive for this synchronous, non-retaining call.
    unsafe {
        check(sr_vr_check(
            path.as_ptr(),
            WIDTH as u32,
            HEIGHT as u32,
            bytes.as_ptr(),
        ))
    }
}
pub(super) struct Session {
    panel: NonNull<c_void>,
    anchor: [f32; 12],
}
impl Session {
    pub fn open(root: &Path) -> Result<Self> {
        let path = sdk(root)?;
        let mut ptr = std::ptr::null_mut();
        // The adapter transfers exclusive ownership only on success.
        unsafe {
            check(sr_vr_open(
                path.as_ptr(),
                WIDTH as u32,
                HEIGHT as u32,
                &mut ptr,
            ))?
        }
        let panel = NonNull::new(ptr).context("No panel handle")?;
        let mut session = Self {
            panel,
            anchor: [0.; 12],
        };
        session.recenter()?;
        Ok(session)
    }
    pub fn recenter(&mut self) -> Result<()> {
        let mut anchor = [0.; 12];
        // The FFI writes exactly one row-major 3 by 4 transform.
        unsafe { check(sr_vr_pose(self.panel.as_ptr(), anchor.as_mut_ptr()))? }
        self.anchor = anchor;
        Ok(())
    }
    pub fn place(&self, cfg: Options) -> Result<()> {
        let transform = placement(self.anchor, cfg)?;
        unsafe {
            check(sr_vr_place(
                self.panel.as_ptr(),
                transform.as_ptr(),
                cfg.width,
            ))
        }
    }
    pub fn present(&self, bytes: &[u8]) -> Result<()> {
        size(bytes)?;
        // The texture upload consumes the frame before returning.
        unsafe { check(sr_vr_frame(self.panel.as_ptr(), bytes.as_ptr())) }
    }
}
impl Drop for Session {
    fn drop(&mut self) {
        unsafe { sr_vr_close(self.panel.as_ptr()) }
    }
}

/// Hold a vertical plane in standing space. Capture yaw and location once,
/// ignoring pitch and roll. Offset moves along the anchor's right axis.
/// Angle the panel toward that same position, never toward a moving head.
pub(super) fn placement(pose: [f32; 12], opt: Options) -> Result<[f32; 12]> {
    let len = pose[2].hypot(pose[10]);
    ensure!(
        pose.iter().all(|x| x.is_finite()) && len > 0.08,
        "Face forward to place the screen"
    );
    let (x, z) = (pose[2] / len, pose[10] / len);
    let dx = opt.distance * x - opt.offset * z;
    let dz = opt.distance * z + opt.offset * x;
    let range = dx.hypot(dz);
    ensure!(range.is_finite() && range > 0., "Choose a valid position");
    let (x, z) = (dx / range, dz / range);
    Ok([
        z,
        0.,
        x,
        pose[3] - dx,
        0.,
        1.,
        0.,
        pose[7] + opt.height,
        -x,
        0.,
        z,
        pose[11] - dz,
    ])
}
#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn moving_sideways_follows_the_room_anchor_and_faces_the_dj() {
        let forward = [1., 0., 0., 2., 0., 1., 0., 1.5, 0., 0., 1., -1.];
        let turned = [0., 0., 1., 2., 0., 1., 0., 1.5, -1., 0., 0., -1.];
        for sign in [-1., 1.] {
            let cfg = Options {
                distance: 1.,
                height: 0.125,
                offset: 0.75 * sign,
                ..Default::default()
            };
            let p = placement(forward, cfg).unwrap();
            assert_eq!([p[3], p[7], p[11]], [2. + cfg.offset, 1.625, -2.]);
            assert_eq!(
                [p[0], p[2], p[8], p[10]],
                [0.8, -0.6 * sign, 0.6 * sign, 0.8]
            );
            let q = placement(turned, cfg).unwrap();
            assert_eq!([q[3], q[7], q[11]], [1., 1.625, -1. - cfg.offset]);
            assert_eq!([q[2], q[10]], [0.8, 0.6 * sign]);
            assert_eq!(placement(turned, Options { width: 2.8, ..cfg }).unwrap(), q);
        }
    }

    #[test]
    fn fixed_plane_is_level_and_faces_the_anchor() {
        let cfg = Options {
            distance: 1.5,
            height: 0.125,
            ..Default::default()
        };
        let mut head = [1., 0., 0., 2., 0., 0.8, -0.6, 1.5, 0., 0.6, 0.8, -1.];
        let first = placement(head, cfg).unwrap();
        assert_eq!(first, [1., 0., 0., 2., 0., 1., 0., 1.625, 0., 0., 1., -2.5]);
        head[10] = 0.;
        head[2] = 1.;
        assert_eq!(
            placement(head, cfg).unwrap(),
            [0., 0., 1., 0.5, 0., 1., 0., 1.625, -1., 0., 0., -1.]
        );
        head[2] = 0.;
        assert!(placement(head, cfg).is_err());
        assert!(placement([f32::NAN; 12], cfg).is_err());
    }
}
