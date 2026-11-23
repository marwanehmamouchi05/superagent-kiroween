#!/usr/bin/env node

process.argv.push('--headless');
await import('./operator-cli.js');
