# Personal Project Tracker Online (iPhone + Win10)

Wersja online (PWA) aplikacji **Personal Project Tracker**, działająca 24/7 na **GitHub Pages** bez własnego serwera i bez konieczności bycia w tym samym Wi-Fi.

- **Kod aplikacji** (ten folder) stoi na **GitHub Pages** — nie zawiera żadnych Twoich prywatnych danych.
- **Twoje projekty, zadania i notatki** zapisują się w osobnym, **prywatnym repozytorium GitHub** (plik `tracker-data.json`) przez GitHub API.
- **PWA na iPhone'a** — ikona na ekranie początkowym, pełny ekran bez paska Safari i dopasowany układ mobilny.

---

## Jak uruchomić (krok po kroku, ok. 5 minut)

### 1. Opublikuj aplikację na GitHub Pages
1. Wypchnij zawartość tego folderu (`ProjectTrackerOnline`) do swojego repozytorium na GitHubie (gałąź `main`).
   - Folder `local-backup/` jest dodany do `.gitignore`, więc Twój prywatny eksport **nie zostanie** wypchnięty do repozytorium kodu.
2. Na GitHubie wejdź w **Settings → Pages**.
3. W sekcji **Build and deployment → Source** wybierz **GitHub Actions**.
4. Po ok. 30–60 sekundach (zakładka **Actions**) strona będzie dostępna pod adresem:
   `https://<twój-login>.github.io/ProjectTrackerOnline/`

### 2. Utwórz prywatne repozytorium na swoje dane
1. Utwórz nowe repozytorium na GitHubie, np. `ProjectTrackerData`.
2. Ustaw widoczność na **Private** (Prywatne).
3. Zaznacz **Add a README file** (dzięki temu od razu powstanie gałąź `main`).

### 3. Wygeneruj GitHub Token (klucz dostępu tylko dla Ciebie)
1. Wejdź w **GitHub → Settings → Developer settings → Personal access tokens → Fine-grained tokens → Generate new token**.
2. Nadaj nazwę (np. `ProjectTracker iPhone Win10`) i ustaw czas wygaśnięcia.
3. W **Repository access** wybierz **Only select repositories** i wskaż:
   - `ProjectTrackerData` (oraz opcjonalnie swoje repo `obsidian`, jeśli chcesz zapisywać pliki `.md` bezpośrednio w Vaulcie).
4. W **Permissions → Repository permissions** ustaw:
   - **Contents**: `Read and write`
5. Kliknij **Generate token** i skopiuj wygenerowany token (`github_pat_...`).

### 4. Podłącz na laptopie (Win10) i zaimportuj obecne projekty
1. Otwórz swój adres GitHub Pages w przeglądarce na Windows 10.
2. Kliknij w górnym pasku **⚙️ Połącz GitHub**.
3. Wpisz swój login, nazwę prywatnego repo (`ProjectTrackerData`), gałąź (`main`) i wklej token → kliknij **Zapisz i połącz**.
4. W tym samym oknie kliknij **📂 Importuj plik JSON** i wybierz plik:
   `local-backup/tracker-data-export.json`
   Wszystkie Twoje dotychczasowe projekty, zadania, podpunkty oraz notatka projektu trafią od razu do prywatnego repo na GitHubie!

### 5. Dodaj na iPhone'a jako aplikację
1. Na laptopie w oknie **☁️ Synchronizacja GitHub** kliknij **📋 Kopiuj kod konfiguracji** i prześlij go sobie prywatnie na iPhone'a (np. przez iCloud Notes / prywatną wiadomość).
2. Na iPhonie otwórz link GitHub Pages w **Safari**.
3. Kliknij przycisk **Udostępnij** (kwadrat ze strzałką w górę) → **Dodaj do ekranu początkowego**.
4. Uruchom nową ikonę **ProjectTracker** z pulpitu iPhone'a.
5. Kliknij **⚙️ Połącz GitHub → 📥 Wklej kod konfiguracji** — gotowe! Od teraz zmiany między iPhonem (po LTE/5G) i laptopem Win10 synchronizują się automatycznie.

---

## Opcjonalnie: Notatki w repozytorium Obsidiana
Domyślnie notatki Markdown zapisują się wewnątrz bazy trackera (`tracker-data.json`) i działają od razu na obu urządzeniach.
Jeśli chcesz, aby zapisywały się bezpośrednio jako pliki `.md` w repozytorium GitHub Twojego Vaulta Obsidian:
1. Kliknij przycisk **🟣** w górnym pasku.
2. Zmień tryb na **Bezpośrednio pliki .md w repo GitHub Vaulta Obsidian**.
3. Podaj nazwę repo Vaulta (np. `obsidian`) i upewnij się, że Twój token ma dostęp `Contents: Read and write` również do tego repo.
