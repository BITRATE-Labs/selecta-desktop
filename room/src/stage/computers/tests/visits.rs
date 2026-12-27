use super::*;

fn step(page: &mut Browser, socket: &mut Socket) -> Result<BrowserStep> {
    loop {
        match page.receive(&socket.read()?.into_data())? {
            BrowserStep::Send(bytes) => socket.send(Message::Binary(bytes.into()))?,
            result => return Ok(result),
        }
    }
}

fn check_read_window(page: &mut Browser, socket: &mut Socket) -> Result<()> {
    for n in 0..WINDOW {
        let request = page.request(&serde_json::to_vec(&json!({"n":n}))?)?;
        socket.send(Message::Binary(request.into()))?;
    }
    assert!(page.request(b"{}").is_err());
    for n in 0..WINDOW {
        let BrowserStep::Reply(plain) = step(page, socket)? else {
            panic!()
        };
        let (meta, data) = split(&plain)?;
        assert_eq!(serde_json::from_slice::<Value>(meta)?, json!({"echo":n}));
        assert_eq!(data, [7; BLOCK]);
    }
    Ok(())
}

#[test]
fn a_browser_can_only_read_on_the_approved_socket() -> Result<()> {
    for approve in [false, true] {
        let (mut host, decision) = host(Duration::from_secs(10), Box::new(|_, _| panic!()));
        host.access = Access::Browser(Box::new(answers));
        assert_ne!(
            host.access.address(&host.code).admission,
            Address::pair(&host.code).admission
        );
        let mut page = Browser::new(&host.code)?;
        assert_eq!(
            page.endpoint,
            edge::lookup(host.access.address(&host.code).admission)
        );
        let stop = host.stopped.clone();
        let state = host.state.clone();
        let (source, mut socket) = lane();
        let home = thread::spawn(move || {
            host.accept(source);
            assert!(host.used.load(Ordering::Acquire));
            let (source, _other) = lane();
            assert!(host.check(source).is_err());
        });
        let BrowserStep::Waiting(name) = step(&mut page, &mut socket)? else {
            panic!()
        };
        let until = Instant::now() + Duration::from_secs(2);
        while *state.lock() == Pairing::Waiting && Instant::now() < until {
            thread::sleep(Duration::from_millis(1));
        }
        assert_eq!(*state.lock(), Pairing::Asking { name: name.clone() });
        assert!(page.request(b"{}").is_err());
        decision.send(approve)?;
        if !approve {
            assert!(
                matches!(step(&mut page, &mut socket), Err(e) if e.to_string().contains("declined"))
            );
            home.join().unwrap();
            assert_eq!(*state.lock(), Pairing::Refused);
            continue;
        }
        assert!(matches!(step(&mut page, &mut socket)?, BrowserStep::Ready));
        check_read_window(&mut page, &mut socket)?;
        assert_eq!(*state.lock(), Pairing::Sharing { name });
        stop.store(true, Ordering::Release);
        home.join().unwrap();
        assert_eq!(*state.lock(), Pairing::Ended);
        assert!(step(&mut page, &mut socket).is_err());
    }
    Ok(())
}

#[test]
fn revoking_mid_read_withholds_the_result() -> Result<()> {
    let (mut host, decision) = host(Duration::from_secs(10), Box::new(|_, _| panic!()));
    let mut page = Browser::new(&host.code)?;
    let stop = host.stopped.clone();
    host.access = Access::Browser(Box::new(move || {
        let stop = stop.clone();
        Box::new(move |_| {
            stop.store(true, Ordering::Release);
            (json!({"op":"block"}), vec![1; BLOCK])
        })
    }));
    let (source, mut socket) = lane();
    let home = thread::spawn(move || host.accept(source));
    assert!(matches!(
        step(&mut page, &mut socket)?,
        BrowserStep::Waiting(_)
    ));
    decision.send(true)?;
    assert!(matches!(step(&mut page, &mut socket)?, BrowserStep::Ready));
    socket.send(Message::Binary(page.request(b"{}")?.into()))?;
    home.join().unwrap();
    assert!(step(&mut page, &mut socket).is_err());
    Ok(())
}
