# Visuals and OBS Implementation Plan

> **For agentic workers:** Use superpowers:subagent-driven-development and track tasks below.

**Goal** Run independent venue shows from the DJ desk and connect OBS locally.

**Architecture** Keep the private draft in React. Publish immutable snapshots through the Stage stream. Use the desktop backend for media files and authenticated OBS requests.

**Tech stack** React, TypeScript, Canvas, Tauri, Rust, OBS WebSocket v5.

**Spec** [Visuals and OBS](../specs/2026-12-21-visuals-obs-design.md)

## Global constraints

Preserve ongoing edits and sessions. No live scene changes or installation. Keep credentials local and out of logs. Never publish a draft, private title or cue audio.

- [ ] Test and implement local OBS control in desk/obs_control.rs and obs-connect.tsx. Check authentication, source ownership, repeated setup and recovery with mock responses.
- [ ] Test and implement profile media, saves and stream snapshots in desk/visuals.rs and desk/stage.rs. Check invalid paths, revisions and restarts with temporary profiles.
- [ ] Test and implement clip readiness and transition rendering in stage.ts. Verify failed media holds the outgoing scene.
- [ ] Test and implement editable surface groups and pixel/UV conversion in visual-layout.tsx. Check Orbit preservation and invalid bounds.
- [ ] Test and implement banks, Auto, Preview and Program in visuals.tsx and visual-show.ts. Integrate with the desk and Settings. Check manual takeover and venue isolation.
- [ ] Run focused Node and Rust suites, typecheck, lint, build and rehearse locally. Review the integrated changes and document remaining hardware checks.
