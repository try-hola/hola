# Feedback template

Requires owner authorization. Use one copy per issue. Keep it free of names, contact details,
hostnames, addresses and credentials; refer to a participant only by code (`P01`).

```text
Issue:        PV-001            (next free number)
Participant:  P01               (codes only; several allowed)
Step:         install | first app | update | backup | other
Severity:     critical | major | minor
What happened:
What was expected:
Where the documentation helped or failed:
Tracked as:   https://github.com/try-hola/hola/issues/<number>   (once filed)
```

## Severity

- **critical:** data lost, a credential or private address exposed, an install that cannot finish
  from the documentation, or a security boundary that does not hold. Blocks the release until it
  is fixed and retested on the current candidate.
- **major:** a step that needs help or workarounds, or an instruction that is wrong.
- **minor:** a rough edge that did not stop anyone.

## Retest

A critical issue is closed in `outcomes.json` only when its `retest` records a pass on the
candidate fingerprint the release would ship. A pass on an older build does not count.
