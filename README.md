# Vinyle Scan

Web app (PWA) pour un petit groupe d'amis : chacun scanne sa collection de
vinyles et tient sa liste d'envies, pour offrir un disque sans risque de
doublon. Elle suit le cahier des charges « App Vinyle Scan V1.0 » (29/11/2026).

## Ce que fait le MVP

| Fonction | Où |
| --- | --- |
| Connexion par code de groupe + prénom, sans email ni mot de passe | écran d'accueil |
| Scan du code-barres EAN/UPC à la caméra, ou saisie des chiffres | Scanner |
| Recherche par nom pour les disques sans code-barres | Scanner |
| Choix de l'édition quand il y en a plusieurs | Scanner |
| Alerte « Déjà chez : Max » / « Personne ne l'a » + « Dans les envies de… » | Scanner |
| Ma collection : pochettes, tri par artiste ou date d'ajout, suppression | Collection |
| Ma liste d'envies, « Reçu → collection » en un geste | Envies |
| Collection et envies de chaque pote | Potes |

Choix par défaut pris pour les questions ouvertes du cahier des charges
(faciles à changer) :

- **Doublon** : le même album compte, quelle que soit l'édition. L'alerte
  précise « la même édition » ou « une autre édition (1959, Columbia) ».
- **Formats** : vinyles uniquement. Si un code-barres ne correspond à aucune
  édition vinyle, l'app affiche quand même les autres formats en le signalant.
- **Identification** : Discogs en premier si un jeton est saisi dans les
  Réglages, MusicBrainz en secours (et sans jeton).

## Mise en ligne (0 €/mois)

L'app est un site statique (aucune compilation) + une base Supabase gratuite
pour partager les données du groupe. Sans base configurée, elle tourne en
**mode local** : tout marche, mais les données restent sur le téléphone.

### 1. Base de données Supabase (5 minutes, une seule fois)

1. Crée un compte gratuit sur <https://supabase.com> puis **New project**
   (région Europe, mot de passe au choix, tu n'en auras pas besoin ensuite).
2. Menu **SQL Editor** → **New query** → colle tout le fichier
   [`supabase/schema.sql`](supabase/schema.sql) → **Run**.
3. Menu **Project Settings** → **API** : copie la **Project URL** et la clé
   **anon public** dans [`js/config.js`](js/config.js).

Ces deux valeurs sont publiques par nature : la base ne montre les données
d'un groupe qu'à qui envoie son code. Choisis donc un code de groupe difficile
à deviner (ex. `jeudi-vinyles-7342`).

### 2. Hébergement

- **GitHub Pages** : le workflow `.github/workflows/pages.yml` teste et publie
  l'app à chaque push sur `main`. À activer une fois dans
  **Settings → Pages → Source : GitHub Actions**. Adresse :
  `https://<ton-compte>.github.io/vinyle-scan/`.
- Ou **Netlify Drop** : glisse le dossier du projet sur
  <https://app.netlify.com/drop>.

La caméra ne fonctionne qu'en `https://`, ce que ces deux hébergeurs
fournissent.

### 3. Partager

Envoie le lien et le code du groupe aux potes. Sur iPhone : Safari → Partager →
« Sur l'écran d'accueil ». Sur Android : Chrome → menu → « Ajouter à l'écran
d'accueil ».

## Discogs (recommandé)

Discogs connaît beaucoup plus de pressages vinyle que MusicBrainz. Chacun peut
créer un jeton gratuit sur <https://www.discogs.com/settings/developers>
(« Generate new token ») et le coller dans **Réglages**. Il reste sur le
téléphone et n'est envoyé qu'à `api.discogs.com`.

## Packs quotidiens

Onglet **Packs** : chaque membre ouvre jusqu'à **10 packs de 5 disques par
jour** (remise à zéro à minuit, heure de Paris) et complète une discothèque
virtuelle, à part de sa vraie collection.

- **Catalogue** : environ 16 000 albums tous genres confondus, tirés de
  Discogs par `scripts/build-catalog*.mjs` (workflow « Build the packs
  catalog », secret `DISCOGS_TOKEN`), publiés dans `data/catalog-v<N>.json`
  (v1 : 3 600 albums, v2 : + Oasis, v3 : catalogue élargi).
- **Rareté** (6 niveaux, de Commun à Ultra légendaire) : plus un album est
  recherché sur Discogs par rapport au nombre de gens qui l'ont, plus il est
  rare. Tous les albums d'Oasis sont Ultra légendaires (noir et or).
- **Cartes holo** : quand tu as aussi le vrai vinyle dans ta collection
  scannée, la carte devient holographique et compte double au classement.
- **Échanges** : dans les packs d'un pote, touche une carte → « Proposer un
  échange » → choisis une de tes cartes. Il accepte ou refuse dans son onglet
  Packs (`supabase/trades.sql`). Les échanges sont rejoués dans l'ordre avec
  les packs : un échange dont une carte n'existait plus est ignoré.
- **Envies** : depuis une carte, « Ajouter le vinyle à mes envies ».
- **Tirage** : la base de données donne une graine aléatoire par pack et
  refuse le 11ᵉ pack du jour (`supabase/packs.sql`). Le contenu du pack se
  déduit de cette graine, donc personne ne peut s'ajouter un disque à la main.
- **Classement** : 1, 3, 10, 30, 100 ou 300 points par disque différent selon
  sa rareté, ×2 pour les cartes holo.

## Stats et valeur

Dans **Ma collection → Stats & valeur** : valeur estimée (prix le plus bas
sur le marché Discogs), disques les plus chers, genres, décennies, artistes,
labels, disque le plus convoité. Le prix apparaît aussi sur la fiche de chaque
disque. Les disques trouvés sur MusicBrainz sont retrouvés sur Discogs par
code-barres si un jeton Discogs est enregistré dans Réglages. Les prix sont
gardés une semaine sur le téléphone.

Un catalogue publié ne doit plus changer, sinon les discothèques changeraient
aussi : pour un nouveau catalogue, incrémenter la version (`CATALOG_VERSION`
dans `js/packs.js` et `VERSION` dans le script).

## Développement

```bash
npm start   # http://localhost:8000
npm test    # tests unitaires, Node 20+, aucune dépendance
```

| Fichier | Rôle |
| --- | --- |
| `index.html`, `css/style.css` | Interface |
| `js/app.js` | Écrans et parcours |
| `js/scanner.js` | Caméra et lecture du code-barres (natif sur Android, ZXing WebAssembly ailleurs) |
| `js/lookup.js` | Recherche Discogs / MusicBrainz par code-barres et par nom |
| `js/store.js` | Données du groupe (Supabase ou local) et détection des doublons |
| `js/packs.js` | Tirage des packs, raretés, discothèque virtuelle, échanges, cartes holo |
| `js/market.js` | Prix Discogs et statistiques de collection |
| `js/config.js` | Adresse et clé publique Supabase |
| `supabase/schema.sql`, `supabase/packs.sql`, `supabase/trades.sql` | Tables et règles d'accès |
| `scripts/build-catalog.mjs` | Construction du catalogue des packs depuis Discogs |
| `sw.js`, `manifest.webmanifest`, `icons/` | Installation sur l'écran d'accueil |

Limite assumée (cahier des charges) : quelqu'un qui connaît le code du groupe
peut agir au nom d'un autre membre. Aucune donnée sensible n'est stockée.
