# Δηλώσεις συμμετοχής στο δείπνο ΕΜΣΤΕ

- [Ζωντανή φόρμα εγγραφής](https://webappngdsib.github.io/NGLG-GALA-REGISTRATIONS/)
- [Λήψη όλων των εγγραφών σε Excel](https://nglg-gala-registrations.dskiad.workers.dev/export)
- [Ιδιωτική βάση Cloudflare D1](https://dash.cloudflare.com/5a065e945debf9d213d6c45a93273ec8/workers/d1)

Για λήψη, εισάγετε το κλειδί εξαγωγής στη σχετική σελίδα. Το αρχείο
`NGLG-GALA-REGISTRATIONS.xlsx` δημιουργείται από τις τρέχουσες εγγραφές της
ιδιωτικής D1 και περιλαμβάνει τις καρτέλες **DEC 2026** και **MAY 2027**.
Οι δοκιμαστικές εγγραφές εξαιρούνται. Ο διαχειριστής ορίζει ένα τυχαίο
κλειδί τουλάχιστον 24 χαρακτήρων ως Secret `EXPORT_ACCESS_KEY` στον Worker.

## Τοπική εκτέλεση και παλαιότερη εναλλακτική Render

Με Node.js 24, το `node server.mjs` ανοίγει τη φόρμα στη διεύθυνση
`http://localhost:3000`. Το `render.yaml` περιγράφει μία υπηρεσία Render με
μόνιμο δίσκο. Χρησιμοποιήστε ένα instance για τον δίσκο SQLite και ορίστε τις
παραμέτρους στο Render αν επιλέξετε αυτή την εναλλακτική εγκατάσταση.

| Μεταβλητή | Τιμή |
| --- | --- |
| `DB_PATH` | `/var/data/dinner.sqlite` στο Render |
| `ENABLE_MAIL_WORKER` | `true` στην παραγωγή |
| `MAIL_FROM` | Διεύθυνση αποστολέα σε επαληθευμένο domain του Resend |
| `RESEND_API_KEY` | Κλειδί αποστολής από το Resend |
| `DEC_ORGANIZER_TO` | Παραλήπτης αναφοράς μετά από κάθε εγγραφή Δεκεμβρίου |
| `MAY_ORGANIZER_TO` | Παραλήπτης ειδοποίησης Μαΐου |
| `DAILY_TO` και `DAILY_BCC` | Παραλήπτες της πρωινής ενημέρωσης από το παλιό `DEC_FINAL_DAILY`, χωρισμένοι με κόμμα |
| `DAILY_START_DATE` | Πρώτη ημερομηνία ενεργοποίησης στη νέα εφαρμογή σε μορφή YYYY-MM-DD |

Η επιβεβαίωση αποστέλλεται αμέσως μετά την καταχώριση. Οι αποτυχημένες
απόπειρες παραμένουν σε ιδιωτική ουρά για επανάληψη έως 23 ώρες. Η αναφορά
Δεκεμβρίου αποστέλλεται μία φορά ανά ημέρα από τις 09:30 ώρα Ελλάδας,
από 20 Νοεμβρίου έως και 18 Δεκεμβρίου 2026. Αν η εφαρμογή ανοίξει αργότερα
την ίδια ημέρα, μπορεί να στείλει τότε. Ορίστε την ημερομηνία μετάβασης και
σταματήστε τον παλιό καθημερινό trigger κατά την ενεργοποίηση του νέου.

## Μεταφορά και εξαγωγή εγγραφών

Εκτελέστε με Python 3 και `openpyxl`, σε χώρο με πρόσβαση στο Excel.
Χρησιμοποιήστε τη νεότερη εξαγωγή κατά τη μετάβαση.

```sh
python import-xlsx.py "GRAND COMMUNICATIONS.xlsx" | node server.mjs import
node server.mjs export dec2026 > dec2026.csv
node server.mjs export may2027 > may2027.csv
```

Οι εντολές Node πρέπει να τρέξουν με το ίδιο `DB_PATH` που χρησιμοποιεί η
υπηρεσία. Για απομακρυσμένη εγκατάσταση μεταφέρετε την εισαγωγή με ιδιωτικό SSH
προς τη διεργασία εισαγωγής. Η εισαγωγή παραλείπει τα ήδη καταχωρισμένα
κινητά ανά συνέλευση και δεν στέλνει αναδρομικά email. Τα Excel, CSV,
αντίγραφα της βάσης και μεταβλητές παραγωγής αποθηκεύονται ιδιωτικά.
Η εξαγωγή υποστηρίζει και τις δύο συνελεύσεις.

Το αρχείο Excel δεν περιείχε καρτέλα `cover`. Η νέα εφαρμογή αποτρέπει
τη διπλή εγγραφή κατά την υποβολή και δεν διαθέτει αναζήτηση προσωπικού
μηνύματος με αριθμό κινητού.

## Παραγωγή στο GitHub Pages και το Cloudflare

Το `index.html` δημοσιεύεται από το `main` στο GitHub Pages. Το `wrangler.jsonc`
συνδέει τον Worker με την ιδιωτική βάση D1. Εφαρμόστε τα αρχεία SQL του
`migrations/` στη βάση D1 με τη σειρά. Το `/health` ελέγχει τη σύνδεση της
φόρμας με τον πίνακα εγγραφών.

Ο Worker χρησιμοποιεί το Gmail API με πρόσβαση `gmail.send`. Το
`info@nglgreece.gr` πρέπει να είναι το εξουσιοδοτημένο γραμματοκιβώτιο ή
επαληθευμένη διεύθυνση αποστολής του. Ορίστε τα `GMAIL_CLIENT_ID`,
`GMAIL_CLIENT_SECRET` και `GMAIL_REFRESH_TOKEN` στα **Secrets** του Worker.
Ορίστε τους παραλήπτες `DAILY_TO` και προαιρετικά `DAILY_BCC` χωρισμένους με
κόμμα. Το `DAILY_START_DATE`, αν υπάρχει, ορίζει την πρώτη επιτρεπτή ημέρα
αποστολής σε μορφή YYYY-MM-DD.

Η προγραμματισμένη ενημέρωση Δεκεμβρίου χρησιμοποιεί 07:30 UTC, δηλαδή
09:30 ώρα Ελλάδας για το συγκεκριμένο διάστημα έως και τις 18 Δεκεμβρίου.
Ο πίνακας `daily_mail` καταγράφει μία προσπάθεια ανά ημέρα. Αν η αποστολή
αποτύχει, ελέγξτε την κατάσταση πριν από τυχόν χειροκίνητη επανάληψη.
Η αποτυχία της επιβεβαίωσης δεν αναιρεί την εγγραφή.

Μετά τη δοκιμή παραγωγής, ενεργοποιήστε τις υποβολές με
`REGISTRATIONS_OPEN=true` στο `wrangler.jsonc` και δημοσιεύστε τη ρύθμιση.

### Registration admin

The Worker serves a private Greek-language registration editor at
`/admin/registrations`. It uses the same D1 records as the Excel export.
Set a separate, randomly generated admin key of at least 32 characters in
Cloudflare Workers & Pages under **Settings → Variables and Secrets** as the
secret `REGISTRATION_ADMIN_KEY`. Store it in your password manager. The Excel
export key does not grant editing access.

To deploy from the repository with the correct Cloudflare account selected,
run `npm ci` and `npx wrangler deploy`. No database migration is required.
Open `/admin/registrations`, sign in, choose a registration, and save the
correction. Sessions expire after one hour. Saving a correction does not send
a new confirmation email.
