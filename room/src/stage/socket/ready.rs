//! Wake one connection for network I/O or locally queued work. No socket
//! handles, events or waiting on the mixer thread.
use super::*;
#[cfg(windows)]
use std::os::windows::io::AsRawSocket;
#[cfg(windows)]
use windows_sys::Win32::Networking::WinSock::*;

pub(super) struct Event {
    #[cfg(windows)]
    handle: WSAEVENT,
}
impl Event {
    pub(super) fn new() -> Result<Self> {
        #[cfg(windows)]
        {
            // SAFETY: no arguments. This event owns its nonzero handle.
            let handle = unsafe { WSACreateEvent() };
            ensure!(handle != 0, "Cannot create a room connection event");
            Ok(Self { handle })
        }
        #[cfg(not(windows))]
        Ok(Self {})
    }
    pub(super) fn wake(&self) {
        #[cfg(windows)]
        // SAFETY: a live event is held by the sender and the socket thread.
        unsafe {
            WSASetEvent(self.handle);
        }
    }
    pub(super) fn subscribe(&self, stream: &TcpStream) -> Result<()> {
        #[cfg(windows)]
        {
            let interests = (FD_READ | FD_WRITE | FD_CLOSE) as i32;
            // SAFETY: the pump owns the connected socket and keeps this
            // dedicated event alive for the duration of its I/O loop.
            let rc =
                unsafe { WSAEventSelect(stream.as_raw_socket() as SOCKET, self.handle, interests) };
            ensure!(rc == 0, "Cannot monitor the room socket");
        }
        #[cfg(not(windows))]
        let _ = stream;
        Ok(())
    }
    pub(super) fn wait(&self, stream: &TcpStream, outbound: &Event) -> Result<()> {
        #[cfg(windows)]
        {
            let handles = [self.handle as _, outbound.handle as _];
            // SAFETY: both handles are live for this synchronous call. The
            // timeout exists for periodic liveness checks, never for timing
            // the delivery of a move or a clock message.
            match unsafe { WSAWaitForMultipleEvents(2, handles.as_ptr(), 0, 250, 0) } {
                0 => {
                    let mut pending = WSANETWORKEVENTS::default();
                    // SAFETY: valid socket, corresponding event and writable
                    // record. WinSock clears the indication atomically. The
                    // next read or flush handles the actual data or error.
                    let rc = unsafe {
                        WSAEnumNetworkEvents(
                            stream.as_raw_socket() as SOCKET,
                            self.handle,
                            &mut pending,
                        )
                    };
                    ensure!(rc == 0, "Cannot read the room connection status");
                }
                1 => {
                    // SAFETY: the queue is drained AFTER resetting its event.
                    // A racing send is seen in the queue or wakes us again.
                    ensure!(
                        unsafe { WSAResetEvent(outbound.handle) } != 0,
                        "Cannot reset a room send event"
                    );
                }
                WSA_WAIT_TIMEOUT => {}
                _ => bail!("Room connection wait failed"),
            }
        }
        #[cfg(not(windows))]
        {
            let _ = (stream, outbound);
            thread::sleep(Duration::from_micros(700));
        }
        Ok(())
    }
}
#[cfg(windows)]
impl Drop for Event {
    fn drop(&mut self) {
        // SAFETY: only the constructor creates an event and no handle is
        // closed until the last sender and pump release their references.
        unsafe {
            WSACloseEvent(self.handle);
        }
    }
}
