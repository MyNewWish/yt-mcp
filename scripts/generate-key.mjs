// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (c) 2026 MyNewWish LLC <https://mynewwish.com>

// `npm run generate-key`: prints a new ENCRYPTION_KEY, on any OS, without openssl.
import { generateKey } from "./setup-lib.mjs";

console.log(generateKey());
