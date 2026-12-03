import { ethers } from 'hardhat';
import * as fs from 'fs';
import * as path from 'path';
import { calculateH3 } from '../test/helpers/h3Helper';

// Verification script for issue #56 (SVG XSS escape).
// Mints 3 tokens with representative payloads on the freshly deployed Amoy
// contract, reads tokenURI() back, decodes the embedded SVG, and saves each
// SVG locally for visual inspection. Also runs lightweight automated asserts.

async function main() {
  const deploymentPath = path.join(__dirname, '..', 'deployments', 'deployment-amoy-latest.json');
  const deployment = JSON.parse(fs.readFileSync(deploymentPath, 'utf-8'));
  const addr: string = deployment.contracts.GeoRelationalNFT;

  console.log(`\nIssue #56 verification on ${deployment.network} (chainId ${deployment.chainId})`);
  console.log(`  GeoRelationalNFT: ${addr}`);
  console.log(`  Fumi:             ${deployment.contracts.Fumi}\n`);

  const [signer] = await ethers.getSigners();
  console.log(`  Signer: ${await signer.getAddress()}\n`);

  const grn = await ethers.getContractAt('GeoRelationalNFT', addr, signer);

  // Tokyo Station-ish base coords; each case gets a unique lon to avoid
  // tokenId collision (tokenId = quadrant*1e20 + |lat|*1e10 + |lon|).
  const baseLat = 35_681_236n;
  const baseLon = 139_767_125n;
  const elevation = 5n;
  const colorIndex = 0n;

  const cases: Array<{ label: string; msg: string; lonOffset: bigint }> = [
    { label: 'normal-japanese', msg: 'こんにちは🌅', lonOffset: 10n },
    { label: 'xss-poc', msg: '</tspan><script>x</script><tspan>', lonOffset: 11n },
    { label: 'xml-five-chars', msg: '<>&"\'', lonOffset: 12n },
  ];

  const outDir = path.join(__dirname, '..', 'svg-samples');
  if (!fs.existsSync(outDir)) fs.mkdirSync(outDir, { recursive: true });

  const results: Array<{
    label: string;
    msg: string;
    tokenId: string;
    txHash: string;
    svgPath: string;
    svgBytes: number;
    asserts: Record<string, boolean>;
  }> = [];

  for (const { label, msg, lonOffset } of cases) {
    const lat = baseLat;
    const lon = baseLon + lonOffset;
    const h3 = calculateH3(Number(lat) / 1e6, Number(lon) / 1e6);

    console.log(`=== ${label} ===`);
    console.log(`  message: ${JSON.stringify(msg)}`);
    console.log(`  coords: lat=${lat} lon=${lon}`);

    const tx = await grn.mint(lat, lon, elevation, colorIndex, msg, h3);
    const rcpt = await tx.wait();
    console.log(`  tx: ${tx.hash}`);

    const ev = rcpt!.logs.find((l: any) => {
      try {
        return grn.interface.parseLog(l)?.name === 'FumiMinted';
      } catch {
        return false;
      }
    });
    const tokenId: bigint = grn.interface.parseLog(ev!)!.args.tokenId;
    console.log(`  tokenId: ${tokenId.toString()}`);
    console.log(
      `  polygonscan: https://amoy.polygonscan.com/token/${addr}?a=${tokenId.toString()}`,
    );

    const uri: string = await grn.tokenURI(tokenId);
    const jsonStr = Buffer.from(uri.split(',')[1], 'base64').toString('utf-8');
    const json = JSON.parse(jsonStr);
    const svg = Buffer.from(json.image.split(',')[1], 'base64').toString('utf-8');

    const svgPath = path.join(outDir, `issue-56-${label}.svg`);
    fs.writeFileSync(svgPath, svg);
    console.log(`  svg: ${svgPath} (${svg.length} bytes)`);

    const asserts: Record<string, boolean> = {};
    if (label === 'xss-poc') {
      asserts['no raw <script>'] = !svg.includes('<script>');
      asserts['no raw </tspan> from payload'] = (svg.match(/<\/tspan>/g) || []).length <= 1; // 1 = template's own closing tag
      asserts['has &lt;script&gt;'] = svg.includes('&lt;script&gt;');
      asserts['has &lt;/tspan&gt;'] = svg.includes('&lt;/tspan&gt;');
    } else if (label === 'xml-five-chars') {
      asserts['has &lt;'] = svg.includes('&lt;');
      asserts['has &gt;'] = svg.includes('&gt;');
      asserts['has &amp;'] = svg.includes('&amp;');
      asserts['has &quot;'] = svg.includes('&quot;');
      asserts['has &#39;'] = svg.includes('&#39;');
    } else if (label === 'normal-japanese') {
      asserts['Japanese+emoji pass-through'] = svg.includes('こんにちは🌅');
    }
    for (const [k, v] of Object.entries(asserts)) {
      console.log(`  ${v ? '✓' : '✗'} ${k}`);
    }

    results.push({
      label,
      msg,
      tokenId: tokenId.toString(),
      txHash: tx.hash,
      svgPath,
      svgBytes: svg.length,
      asserts,
    });
    console.log('');
  }

  const summary = {
    timestamp: new Date().toISOString(),
    network: deployment.network,
    chainId: deployment.chainId,
    contracts: { GeoRelationalNFT: addr, Fumi: deployment.contracts.Fumi },
    results,
  };
  const summaryPath = path.join(outDir, 'issue-56-summary.json');
  fs.writeFileSync(summaryPath, JSON.stringify(summary, null, 2));
  console.log(`Summary: ${summaryPath}`);

  const allPass = results.every((r) => Object.values(r.asserts).every(Boolean));
  console.log(`\nOverall: ${allPass ? 'PASS ✓' : 'FAIL ✗'}`);
  if (!allPass) process.exit(1);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
