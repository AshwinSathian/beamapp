# Release checklist (real devices)

Run before every release after `make ci` is green. Record results in docs/perf-log.md.

| # | Check | Devices | Pass when |
|---|---|---|---|
| 1 | Send 2 GiB, Mac Chrome → iPhone Safari (service-worker path) | Mac + iPhone | file opens, size matches, done screen says "Check it finished" |
| 2 | Send a 50-photo folder from iPhone (Files picker) → Mac Chrome (FSA) | iPhone + Mac | all files, sizes match, folder structure kept |
| 3 | Android Chrome → Windows Edge, 1 GiB | Android + Windows | SHA-256 matches |
| 4 | Lock the iPhone mid-transfer, unlock within 30 s | iPhone | transfer resumes and completes |
| 5 | Switch Wi-Fi → mobile data mid-transfer on the phone | phone | resumes (direct or relayed), completes |
| 6 | Open a link in WhatsApp's in-app browser | phone | "Open in your browser" screen, copy link works |
| 7 | Receiver behind a network that blocks UDP | any | connects via relay in under 6 s, "Relayed" tag shows |
| 8 | VoiceOver (iOS) and VoiceOver (macOS) through send and receive | both | every control named, stages announced |
| 9 | Reduced motion on | any | no movement beyond opacity fades |
| 10 | 400% zoom and 320 px width | desktop | no horizontal scroll, nothing clipped |
