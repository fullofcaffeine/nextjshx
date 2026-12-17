#!/usr/bin/env node

import process from "node:process";

import { runCliProcess } from "../.tmp/src/cli.js";

await runCliProcess(process.argv.slice(2));
