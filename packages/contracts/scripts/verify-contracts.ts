import hre, { run } from 'hardhat';
import * as fs from 'fs';
import * as path from 'path';

interface DeploymentInfo {
  network: string;
  chainId: number;
  deployer: string;
  timestamp: string;
  contracts: {
    DateTime: string;
    GeoMath: string;
    GeoMetadata: string;
    NOROSIIcons: string;
    Fumi: string;
    GeoRelationalNFT: string;
  };
  // GeoRelationalNFT constructor args recorded by deploy.ts (Issue #151 / #187).
  // `initialAuthorizedSigner` is the value passed to the constructor; `authorizedSigner` is the
  // current signer and may have been rotated since, so it is only a fallback for old manifests.
  initialAuthorizedSigner?: string;
  // Renderer passed to the constructor; `contracts.GeoMetadata` is the fallback for a manifest
  // written before any setRenderer swap.
  initialRenderer?: string;
  authorizedSigner: string;
  royaltyReceiver: string;
  royaltyBps: number;
}

type VerifyTask = {
  name: string;
  address: string;
  args: unknown[];
};

async function main() {
  const networkName = hre.network.name;

  console.log('\n' + '='.repeat(70));
  console.log('Contract Verification');
  console.log('='.repeat(70));
  console.log('\n  Network:   ', networkName);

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
    'NOROSIIcons',
    'Fumi',
    'GeoRelationalNFT',
  ];
  const missing = requiredContracts.filter((name) => !raw.contracts?.[name]);
  if (missing.length > 0) {
    console.error(`\n  Deployment file missing contracts: ${missing.join(', ')}`);
    console.error('  Re-deploy or check the file: ' + filepath);
    process.exit(1);
  }
  // A royaltyBps of 0 is a valid config, so check for presence, not truthiness.
  if (!raw.authorizedSigner || raw.royaltyReceiver === undefined || raw.royaltyBps === undefined) {
    console.error(
      '\n  Deployment file missing authorizedSigner / royaltyReceiver / royaltyBps ' +
        '(the GeoRelationalNFT constructor args).',
    );
    console.error('  Re-deploy or check the file: ' + filepath);
    process.exit(1);
  }
  const deployment: DeploymentInfo = raw;
  const c = deployment.contracts;

  console.log('  Deployer:  ', deployment.deployer);
  console.log('  Deployed:  ', deployment.timestamp);

  let successCount = 0;
  let failCount = 0;

  const tasks: VerifyTask[] = [
    { name: 'DateTime', address: c.DateTime, args: [] },
    { name: 'GeoMath', address: c.GeoMath, args: [] },
    { name: 'NOROSIIcons', address: c.NOROSIIcons, args: [] },
    { name: 'Fumi', address: c.Fumi, args: [c.DateTime, c.NOROSIIcons] },
    { name: 'GeoMetadata', address: c.GeoMetadata, args: [c.Fumi] },
    {
      name: 'GeoRelationalNFT',
      address: c.GeoRelationalNFT,
      args: [
        c.GeoMath,
        deployment.initialRenderer ?? c.GeoMetadata,
        deployment.initialAuthorizedSigner ?? deployment.authorizedSigner,
        deployment.royaltyReceiver,
        deployment.royaltyBps,
      ],
    },
  ];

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
