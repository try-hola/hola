/**
 * Official catalog bundles published before supply-chain attestations (spec 023).
 * A bundle listed here (same reference AND digest) is never refused for missing
 * attestations. From the first Hola release that ships it this list is FROZEN and
 * never grows: a test pins its hash. See docs/release/ARTIFACT_TRUST.md.
 *
 * PROVISIONAL until the catalog's attesting publish workflow is merged: it must be
 * regenerated once after that merge (and the pinned hash updated in the same
 * commit) before the first Hola release that ships it.
 *
 * Generated 2026-12-22 against try-hola/apps 0e47b17d33e19d4205501c9650873bab666d3d44 by
 * `bun run --cwd packages/release supply-chain grandfather`.
 */

import type { GrandfatherEntry } from './supply-chain';

export const GRANDFATHERED_OFFICIAL_BUNDLES: readonly GrandfatherEntry[] = [
  {
    ref: 'ghcr.io/try-hola/actual-budget:1.3.4',
    version: '1.3.4',
    digest: 'sha256:482de9e0fb4a26c83c1f0c000f665dbf271afb05271b35d9ac5ea69f74a9080a',
  },
  {
    ref: 'ghcr.io/try-hola/audiobookshelf:0.1.0',
    version: '0.1.0',
    digest: 'sha256:8a907565c3f64fc3fe3eb44deb31745dc6011294269ab2ee00f13e1f913fea85',
  },
  {
    ref: 'ghcr.io/try-hola/backrest:2.2.4',
    version: '2.2.4',
    digest: 'sha256:1905068305fdbdc20e8e861e31c1de8a8ae63ff7c1beba21d30a362f82aae5a1',
  },
  {
    ref: 'ghcr.io/try-hola/bookstack:0.1.1',
    version: '0.1.1',
    digest: 'sha256:98b8ee798c5b02116b9434067aa7a94cd543f0775af0020ffdcd091b84db3bc4',
  },
  {
    ref: 'ghcr.io/try-hola/calibre-web:1.4.1',
    version: '1.4.1',
    digest: 'sha256:63f35152c5712b96f10d5f677c358fadc62ffb3f226034f2af63964775bdd4e3',
  },
  {
    ref: 'ghcr.io/try-hola/code-server:0.1.0',
    version: '0.1.0',
    digest: 'sha256:8c2f3a1902cadbc1fb1337b3c3dbc2407e2abcdb9d6a94640f25716b06637aa6',
  },
  {
    ref: 'ghcr.io/try-hola/craft-apps:0.1.3',
    version: '0.1.3',
    digest: 'sha256:9d62905ff7b733332f9634512bc3e6baae5715558b01b3cf43773f3b55ba13c1',
  },
  {
    ref: 'ghcr.io/try-hola/dozzle:0.1.3',
    version: '0.1.3',
    digest: 'sha256:548b53e1d43c63821f5a79572b72537d9adf36e8964d791879cc87cf7b5e1b0b',
  },
  {
    ref: 'ghcr.io/try-hola/freshrss:0.1.0',
    version: '0.1.0',
    digest: 'sha256:96356c74ff99a875abb942987052daef4ce347abc522e451e0c9e57109f2e8b5',
  },
  {
    ref: 'ghcr.io/try-hola/gitea:3.0.2',
    version: '3.0.2',
    digest: 'sha256:0b2b8e7f3190c5ec295c419e9caf28d2db6ed3865759776f10feb7975934749b',
  },
  {
    ref: 'ghcr.io/try-hola/guacamole:2.0.6',
    version: '2.0.6',
    digest: 'sha256:fe3bd8ebda7a88167293d6167b421d513dc5001f64b247edbd16ed91278471bd',
  },
  {
    ref: 'ghcr.io/try-hola/hangar:1.4.11',
    version: '1.4.11',
    digest: 'sha256:ff898f470fdeb1e776d1941c45ae561042267e305d88249e0f75f24de5ffb6a3',
  },
  {
    ref: 'ghcr.io/try-hola/hangar:2.0.0-rc.1',
    version: '2.0.0-rc.1',
    digest: 'sha256:ed077f4d455a9b9eb5dd5808230a7d8bc8f974b49513e2bbc6bd9d5402d27b3c',
  },
  {
    ref: 'ghcr.io/try-hola/hindsight:0.2.1',
    version: '0.2.1',
    digest: 'sha256:0a345fd169e9473ceaa6304b2cbf6b8824009a1ea5f80c353ad943a94e2094ea',
  },
  {
    ref: 'ghcr.io/try-hola/hindsight:0.3.0',
    version: '0.3.0',
    digest: 'sha256:634670cbb97f68990d79d2165fdc6ca7501b9bf55042ea22860a40215332e221',
  },
  {
    ref: 'ghcr.io/try-hola/homepage:1.4.4',
    version: '1.4.4',
    digest: 'sha256:49d50efa3db07e23f5c5e560c67a79af9563d367239207826804b92f9ce4c4ce',
  },
  {
    ref: 'ghcr.io/try-hola/immich:2.1.6',
    version: '2.1.6',
    digest: 'sha256:e3548e510ace28f33ea54a3f4cc08eb6eec1529ffc9e508e6196b770ad264265',
  },
  {
    ref: 'ghcr.io/try-hola/jellyfin:0.1.0',
    version: '0.1.0',
    digest: 'sha256:0b821a35cf9f352a96922440e59283026f5a903ea1ecf020726418450d4e4a73',
  },
  {
    ref: 'ghcr.io/try-hola/karakeep:0.1.0',
    version: '0.1.0',
    digest: 'sha256:dcdb8c4dcda118ca14043f08ff9f5ccf6e944d2a5ed4d0a926ba06dbcdf710c4',
  },
  {
    ref: 'ghcr.io/try-hola/mealie:2.0.7',
    version: '2.0.7',
    digest: 'sha256:f2d0ce9c4f4e242dc67113e435232361976de080d07f7ac4ef090ab7b63b56c0',
  },
  {
    ref: 'ghcr.io/try-hola/n8n:1.4.6',
    version: '1.4.6',
    digest: 'sha256:a161541c01b5b8bc965ee3cac76611b1ea27fb5a72743175088e5dbacdf71e34',
  },
  {
    ref: 'ghcr.io/try-hola/navidrome:0.2.0',
    version: '0.2.0',
    digest: 'sha256:531965676f90f1172a9e5c1af350e19230d64745e9f5a1221b83344bb7264399',
  },
  {
    ref: 'ghcr.io/try-hola/nextcloud:0.1.1',
    version: '0.1.1',
    digest: 'sha256:ef5b109d6b5240f64d93678db8957e5b954864a0b868aaa4b5fb567d47894a33',
  },
  {
    ref: 'ghcr.io/try-hola/omnigraph:0.1.1',
    version: '0.1.1',
    digest: 'sha256:95da433d5cac87f23b5c5c4b0a33717385f00870e76446451f43e9dafcafb352',
  },
  {
    ref: 'ghcr.io/try-hola/omnigraph:0.2.0',
    version: '0.2.0',
    digest: 'sha256:80eaccbdf3e873d07d7d5f554c0f0e38fb1a6acfdc5512078373b9cf0236897d',
  },
  {
    ref: 'ghcr.io/try-hola/open-webui:0.1.2',
    version: '0.1.2',
    digest: 'sha256:a3769de9bafe633f88f54201bb8b1306fc963b05a60946f000cc05143c1328f9',
  },
  {
    ref: 'ghcr.io/try-hola/paperless-ngx:3.0.6',
    version: '3.0.6',
    digest: 'sha256:79cf63c245fe872567924a536e2d1383d73cf6f0717b445d1b115fbd9e794152',
  },
  {
    ref: 'ghcr.io/try-hola/postiz:2.2.5',
    version: '2.2.5',
    digest: 'sha256:3b6468c0a1e166e56194b30d9883da2f6048eef65bf8a290d90a0cdcd76e76ab',
  },
  {
    ref: 'ghcr.io/try-hola/remo:0.10.3',
    version: '0.10.3',
    digest: 'sha256:aa8a3ed6fd2d9820bd1b92ce65bcea3ccc9c37aa395c7be88ec54943e00a4dc8',
  },
  {
    ref: 'ghcr.io/try-hola/running-man:0.1.6',
    version: '0.1.6',
    digest: 'sha256:b12492583871a5f04519ab26aaee7f8f35fc531c5a325a1b17429fd6e2af2348',
  },
  {
    ref: 'ghcr.io/try-hola/stirling-pdf:0.1.0',
    version: '0.1.0',
    digest: 'sha256:7bfdb752a86495574f84350d88685590cefa37d4ed7550a8023512da2753625a',
  },
  {
    ref: 'ghcr.io/try-hola/tuxee:0.1.3',
    version: '0.1.3',
    digest: 'sha256:c380ad84c7d17f63dd8ad17c43e67e9faafd4aab5d1c43a05f7696fe74a349c0',
  },
  {
    ref: 'ghcr.io/try-hola/uptime-kuma:2.0.4',
    version: '2.0.4',
    digest: 'sha256:2061f271caedeff0ccbd018f8384f4cc24d71d53d493f20532f9316a93574c3c',
  },
  {
    ref: 'ghcr.io/try-hola/vaultwarden:1.4.6',
    version: '1.4.6',
    digest: 'sha256:9e5297445d1d5624322206e434a089725fe18a192825e72a211ed366a2726304',
  },
  {
    ref: 'ghcr.io/try-hola/webtop:1.1.6',
    version: '1.1.6',
    digest: 'sha256:7fcba63e80425d641256198e99dadf90d1b41537ee60830a498eca23b02cbf4c',
  },
];
