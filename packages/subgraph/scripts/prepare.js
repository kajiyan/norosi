#!/usr/bin/env node
const Mustache = require('mustache');
const fs = require('fs');
const path = require('path');

const network = process.argv[2];
if (!network) {
  console.error('Usage: node scripts/prepare.js <network>');
  console.error('Available networks: amoy, polygon');
  process.exit(1);
}

const configPath = path.join(__dirname, '..', 'config', `${network}.json`);
if (!fs.existsSync(configPath)) {
  console.error(`Config not found: ${configPath}`);
  console.error(
    'Available configs:',
    fs.readdirSync(path.join(__dirname, '..', 'config')).join(', '),
  );
  process.exit(1);
}

const config = JSON.parse(fs.readFileSync(configPath, 'utf8'));
const template = fs.readFileSync(path.join(__dirname, '..', 'subgraph.template.yaml'), 'utf8');
const output = Mustache.render(template, config);

const outputPath = path.join(__dirname, '..', 'subgraph.yaml');
fs.writeFileSync(outputPath, output);
console.log(
  `Generated subgraph.yaml for ${network} (network: ${config.network}, address: ${config.address})`,
);
