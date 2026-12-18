// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (c) 2026 MyNewWish LLC <https://mynewwish.com>

// `npm run generate-key`: prints a new ENCRYPTION_KEY, on any OS, without openssl.
import { randomBytes } from "node:crypto";

console.log(randomBytes(32).toString("base64"));
