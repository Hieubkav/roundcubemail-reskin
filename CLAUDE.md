# Roundcube reskin — agent notes

## Production (Vietnix cPanel)

- URL: https://roundcube.vitrasau.info.vn
- Server: `host69.vietnix.vn`
- SSH host alias: `vietnix-roundcubemail-reskin` (see `~/.ssh/config`)
  - User: `momovitr`
  - Port: `22`
  - Key: `~/.ssh/vietnix_host69` (unencrypted, cPanel key name `vietnix_host69_roundcube`)
- App root: `/home/momovitr/roundcube.vitrasau.info.vn`
- DocumentRoot: `.../public_html`
- Git remote: https://github.com/Hieubkav/roundcubemail-reskin.git

Do not commit `config/config.inc.php`, `config-server.inc.php`, `dist-deploy/`, `vendor/`, or JS deps (`program/js/jquery.min.js`, tinymce, `skins/elastic/deps`).

## Deploy

Push to `master` triggers `.husky/pre-push` -> `scripts/deploy-vietnix.mjs`, which waits for GitHub `origin/master` to sync and SSHes into `host69.vietnix.vn` (`git fetch origin master && git reset --hard origin/master`). Manual deploy: `npm run deploy`. See [docs/DEPLOY.md](docs/DEPLOY.md).
