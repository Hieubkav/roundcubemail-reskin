# Deploy Roundcube (Vietnix cPanel)

## SSH (local)

```
Host vietnix-roundcubemail-reskin
  HostName host69.vietnix.vn
  User momovitr
  Port 22
  IdentityFile ~/.ssh/vietnix_host69
  IdentitiesOnly yes
```

```bash
ssh vietnix-roundcubemail-reskin
# app: ~/roundcube.vitrasau.info.vn
```

## What is on the server vs git

Git tracks application source (including `sogo`, `satek-dark`, and PHP intl fallbacks).

**Not** in git (already on prod, do not `git clean`):

- `config/config.inc.php`
- `config/defaults.inc.php`, `config/mimetypes.php`
- `vendor/` (`composer install --no-dev --optimize-autoloader` with PHP 8.3)
- `program/js/jquery.min.js`, `program/js/publickey.js`, `program/js/tinymce/`, `plugins/enigma/openpgp.min.js`, `plugins/managesieve/codemirror/`, `skins/elastic/deps/` (via `php bin/install-jsdeps.sh`)
- `logs/`, `temp/`

DocumentRoot is `public_html/`. PHP on the vhost is 8.3 (`ea-php83`); keep the IDNA/collator fallbacks intact.

## Auto-Deploy (Husky + SSH)

- On every `git push origin master`, `.husky/pre-push` triggers `scripts/deploy-vietnix.mjs --from-pre-push`, waits for GitHub `origin/master` to update, then SSHes to `vietnix-roundcubemail-reskin` and runs `git fetch origin master && git reset --hard origin/master`.
- Auto-deploy log: `logs/deploy-hook.log` (gitignored).
- Manual immediate deploy: `npm run deploy`
- Skip auto-deploy for one push: `$env:SKIP_VIETNIX_DEPLOY='1'; git push origin master`
