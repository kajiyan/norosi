import hre, { run } from 'hardhat';
import * as fs from 'fs';
import * as path from 'path';

// Chain name mapping (same as deploy.ts)
const CHAIN_NAMES: Record<string, string> = {
  amoy: 'amoy',
  polygon: 'polygon',
  sepolia: 'sepolia',
  hardhat: 'amoy',
  localhost: 'amoy',
};

interface DeploymentInfo {
  network: string;
  chainId: number;
  deployer: string;
  timestamp: string;
  contracts: {
    DateTime: string;
    GeoMath: string;
    GeoMetadata: string;
    NOROSIFont: string;
    Fumi: string;
    GeoRelationalNFT: string;
  };
  // Issue #151: optional for backward-compat with pre-#151 deployment manifests
  authorizedSigner?: string;
  // Issue #187: optional for backward-compat with pre-#187 manifests (ERC-2981 royalty)
  royaltyReceiver?: string;
  royaltyBps?: number;
}

type VerifyTask = {
  name: string;
  address: string;
  args: unknown[];
};

async function main() {
  const networkName = hre.network.name;
  const chainName = CHAIN_NAMES[networkName] || networkName;

  console.log('\n' + '='.repeat(70));
  console.log('Contract Verification');
  console.log('='.repeat(70));
  console.log('\n  Network:   ', networkName);
  console.log('  Chain Name:', chainName);

  // Load deployment file
  const filepath = path.join(
    __dirname,
    '..',
    'deployments',
    `deployment-${networkName}-latest.json`,
  );
  if (!fs.existsSync(filepath)) {
    console.error(`\n  No deployment file found: ${filepath}`);
    console.error('  Deploy first with: pnpm deploy:' + networkName);
    process.exit(1);
  }

  const raw = JSON.parse(fs.readFileSync(filepath, 'utf-8'));
  const requiredContracts = [
    'DateTime',
    'GeoMath',
    'GeoMetadata',
    'NOROSIFont',
    'Fumi',
    'GeoRelationalNFT',
  ];
  const missing = requiredContracts.filter((name) => !raw.contracts?.[name]);
  if (missing.length > 0) {
    console.error(`\n  Deployment file missing contracts: ${missing.join(', ')}`);
    console.error('  Re-deploy or check the file: ' + filepath);
    process.exit(1);
  }
  const deployment: DeploymentInfo = raw;
  const c = deployment.contracts;

  console.log('  Deployer:  ', deployment.deployer);
  console.log('  Deployed:  ', deployment.timestamp);

  // Issue #151: counters must be declared before the conditional task array
  // construction so the pre-#151 manifest skip path can bump failCount.
  let successCount = 0;
  let failCount = 0;

  // Verification tasks. GeoRelationalNFT verification needs all 7 constructor
  // args: authorizedSigner (post-#151) plus royaltyReceiver/royaltyBps (post-#187).
  // Manifests missing any of these are skipped with a warning so the rest of the
  // suite still verifies. Use `!== undefined` for the royalty fields — a
  // royaltyBps of 0 is a valid config and must NOT be treated as absent.
  const baseTasks: VerifyTask[] = [
    { name: 'DateTime', address: c.DateTime, args: [] },
    { name: 'GeoMath', address: c.GeoMath, args: [] },
    { name: 'GeoMetadata', address: c.GeoMetadata, args: [] },
    { name: 'NOROSIFont', address: c.NOROSIFont, args: [] },
    { name: 'Fumi', address: c.Fumi, args: [c.DateTime, c.NOROSIFont] },
  ];

  let tasks: VerifyTask[];
  if (
    deployment.authorizedSigner &&
    deployment.royaltyReceiver !== undefined &&
    deployment.royaltyBps !== undefined
  ) {
    tasks = [
      ...baseTasks,
      {
        name: 'GeoRelationalNFT',
        address: c.GeoRelationalNFT,
        args: [
          c.Fumi,
          c.GeoMath,
          c.GeoMetadata,
          chainName,
          deployment.authorizedSigner,
          deployment.royaltyReceiver,
          deployment.royaltyBps,
        ],
      },
    ];
  } else {
    console.warn(
      `\n  ⚠️  GeoRelationalNFT verify skipped: deployment manifest is missing 'authorizedSigner' ` +
        `(pre-#151) or 'royaltyReceiver'/'royaltyBps' (pre-#187). Re-run pnpm deploy:${networkName} ` +
        `with the current contract code to regenerate the manifest.`,
    );
    failCount++;
    tasks = baseTasks;
  }

  for (const task of tasks) {
    console.log(`\n  Verifying ${task.name} at ${task.address}...`);
    try {
      await run('verify:verify', {
        address: task.address,
        constructorArguments: task.args,
      });
      console.log(`    ${task.name} verified`);
      successCount++;
    } catch (error: unknown) {
      const message = error instanceof Error ? error.message : String(error);
      if (message.includes('Already Verified') || message.includes('already verified')) {
        console.log(`    ${task.name} already verified`);
        successCount++;
      } else {
        console.error(`    ${task.name} verification failed: ${message}`);
        failCount++;
      }
    }
  }

  console.log('\n' + '='.repeat(70));
  console.log(`  Results: ${successCount} verified, ${failCount} failed`);

  if (failCount > 0) {
    console.log('  Some verifications failed. Check errors above.\n');
    process.exit(1);
  } else {
    console.log('  All contracts verified successfully.\n');
  }
}

main().catch((error) => {
  console.error('\nVerification failed:', error.message || error);
  process.exit(1);
});
