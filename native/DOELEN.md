# Doelen: eigen GBA-emulator voor Tarik

Elke regel is meetbaar. Een automatische test (`tests/run_tests.sh`) meet ze.

| # | Doel | Meetlat (geslaagd als…) |
|---|------|-------------------------|
| 1 | Start het spel | Pokémon Fire Red draait; na 600 frames is het beeld niet zwart (> 1000 unieke pixels anders dan zwart). |
| 2 | Juiste snelheid | Normaal tempo is 59,7 fps (±2%) gemeten over 10 seconden. |
| 3 | Snel spelen | Turbo haalt 8× normaal tempo (±2% meetmarge, zoals doel 2); motor haalt ongeremd ≥ 20× (≥ 1200 fps). |
| 4 | Oude save werkt | Je OpenEmu-save wordt geladen: het spel toont "CONTINUE" (screenshot-controle) en het origineel blijft onaangeraakt (zelfde SHA-256 vóór en na). |
| 5 | Snel opslaan/laden | 4 snelslots. Test: opslaan → 300 frames verder → laden geeft exact hetzelfde beeld (byte voor byte). |
| 6 | Terugspoelen | Minstens 20 seconden terugspoelen; terug naar een eerder beeld dat exact klopt. |
| 7 | Mooier beeld | Minstens 4 beeldstanden (scherp, kleurcorrectie, LCD-raster, glad/scale2x) + volledig scherm; elke stand geeft een ander beeld. |
| 8 | Save blijft veilig | Spel-save wordt automatisch weggeschreven (bij afsluiten + elke 30 s) en er blijven 5 back-ups. |
| 9 | Stabiel | 30 minuten speeltijd (108.000 frames) zonder crash, geheugen groeit < 10 MB. |
| 10 | Echte Mac-app | Dubbelklik op `GBA Speler.app` opent het spel; werkt met toetsenbord én controller (code-controle). |
