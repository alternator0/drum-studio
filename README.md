# Drum Studio

[![License: MIT](https://img.shields.io/badge/License-MIT-blue.svg)](LICENSE)

Lokalne studio do **AI-wspomaganej transkrypcji i ręcznej edycji MIDI perkusji** — z falami ścieżek u góry, zsynchronizowanym wideo coveru obok i żywym zapisem nutowym MuseScore na dole.

## Najważniejsze funkcje
- **Wbudowany import audio, wideo coverów i linków (`yt-dlp`: YouTube / Instagram / TikTok)** z opcjonalną separacją:
  - `BS-RoFormer-SW` (izolacja perkusji z miksu),
  - `MDX23C-DrumSep` (6 niezależnych ścieżek: `kick`, `snare`, `toms`, `hh`, `ride`, `crash`),
  - startowe szkice AI: **0. Puste MIDI**, **1. ADTOF + DSP**, **2. OaF-Drums**, **3. ADTOF + OaF**, **4. DrumSep + ADTOF**.
- **Zwijanie ścieżek i całej grupy `DrumSep (6 ścieżek)`** jednym kliknięciem (+ `S`/`M` dla grupy i każdej ścieżki).
- **3 tryby wyraźnych słupków MIDI** (14 instrumentów GM z kolorami, kształtami i skrótami `K`, `S`, `Rm`, `T1`, `T2`, `FT`, `H`, `Hp`, `Ho`, `R`, `Rb`, `C1`, `C2`, `Sp`):
  - **Rozbity** — każdy bęben na swoim stemie,
  - **Na głównej** — wszystkie uderzenia naraz na ścieżce `Perkusja (mix)` w 3 pasmach,
  - **Wszystko wszędzie** — wszystkie uderzenia widoczne na każdej ścieżce.
- **Pełny edytor MIDI na falach z klejeniem do siatki (`Snap`: `1/4`, `1/8`, `1/16`, `1/32`, `1/8T`, `1/16T`, `OFF`)**:
  - dodawanie (`✎ Rysuj` lub podwójne kliknięcie), przesuwanie w czasie (`Alt` = swobodnie), zmiana `velocity` (przeciągnięcie pionowe lub `Shift+Scroll`), zaznaczanie prostokątem (Marquee) i akcje zbiorcze,
  - historia **Undo/Redo** (`Ctrl+Z` / `Ctrl+Shift+Z`) i autozapis do `project.json`,
  - **Tap-to-Record** (nagrywanie klawiaturą w czasie rzeczywistym, także na `0.5×`),
  - **Metronom**, korekta **`BPM` (`÷2`/`×2`)** i **`Ustaw „Raz”`**,
  - **Kopiowanie / wklejanie / powielanie całych taktów** (PPM na linijce taktów),
  - **Wykryj piki z fali → MIDI** w zaznaczonym zakresie A–B.
- **Inteligentne progi `Progi` na żywo** — aktualizują `ghost (●)` i `accent >` bezpośrednio w MIDI, **nie nadpisując** uderzeń ręcznie dodanych lub zmienionych (`🔒`).
- **Eksport:** `MIDI (czas oryginalny)`, `MIDI (siatka/BPM)`, `MusicXML`, `MuseScore (.mscz)`, `PDF`.
- **Odsłuch Web Audio API bez dryfu:** `Stemy (S/M)`, `Drums`, `Oryginał`, `MIDI`, `L: Stemy / R: MIDI`, `Oba` (z próbek GM wyekstrahowanych z `MuseScore_General.sf3`).
- **Wyrównanie rytmu (niedestrukcyjne przełączniki):** **`Stała`** | **`Elastyczna`** (przeciągane znaczniki bitów z `beat-this`, zero strat jakości audio) | **`Wyprostowane`** (prostuje wszystkie stemy `Cięcie na bity` lub `Rubberband` + opcjonalnie wideo coveru, z pełnym powrotem do oryginału).

## Szybki start
Wymagania: `uv` (Python 3.10–3.12), `ffmpeg`, `MuseScore 3` lub `4` (`mscore3` / `mscore4`).

```bash
# Linux / macOS
./start.sh
# lub otwarcie konkretnego folderu projektu:
./start.sh /sciezka/do/projektu
```

Na Windowsie uruchom `start.bat`.

## Skróty klawiszowe
| Skrót | Działanie |
|---|---|
| `Spacja` | Play / Pauza |
| `1` / `2` | Tryb Zaznacz / Tryb Rysuj (ołówek) |
| `Z` | Przełącznik A/B: Ścieżki ↔ Tylko MIDI (gdy leci — cofa i odpala od początku!) |
| `K / X / Q / A / S / D` | Kick / Snare / Rim / High Tom / Mid Tom / Floor Tom |
| `C / W / E / B / R / V / T / F` | HH Cl / HH Ped / HH Open / Ride / Ride Bell / Crash 1 / Crash 2 / Splash |
| `Ctrl+Z` / `Ctrl+Shift+Z` | Cofnij / Ponów |
| `G` / `Del` | Przełącz Ghost / Usuń zaznaczone |
| `L` / `M` | Pętla bieżącego taktu / Metronom |
| `Shift + przeciągnięcie` | Pętla A–B na fali lub linijce |
| `Alt + przeciągnięcie` | Przesuwanie bez klejenia do siatki |
| `Shift + Scroll` | Zmiana `velocity` zaznaczonych uderzeń |
| `Ctrl + Scroll` / `Shift + Scroll` | Zoom osi czasu (lub `velocity` gdy zaznaczone słupki) |
| `Scroll` / `Alt + Scroll` | Przewijanie ścieżek góra/dół · przewijanie czasu lewo/prawo |
| `Środkowy przycisk + przeciągnij ↔ / ↕` | Przesuwanie czasu / rozszerzanie i zwężanie wysokości ścieżek |
| `Shift + środkowy przycisk + przeciągnij` | Płynny zoom czasu |
| `Ctrl + lewy przycisk + przeciągnij` | Zaznaczanie wielu słupków (ramka / przeciąganie po paskach) |
| `Alt + ← / →` | Skok o 1 klatkę wideo |
| `Shift + ← / →` | Poprzedni / następny takt |
| `PPM na takcie` | Kopiuj / Wklej / Powiel / Wyczyść takt / Ustaw „Raz” |
| `PPM na słupku` | Zmień instrument / Ghost / Akcent / Zablokuj / Usuń |

## Licencja
MIT
