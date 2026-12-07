import { runVerification } from './verification.mjs';
import { verifyHome, verifyNavigation } from './verify-browser.mjs';
import { verifyInvalid, verifyMcp, verifyQueries } from './verify-mcp.mjs';
import { verifyFormats, verifyFreshness, verifyObservations } from './verify-observations.mjs';
import { verifyOnboarding } from './verify-onboarding.mjs';

export const releaseChecks = {
  F3: verifyMcp,
  F1: verifyHome,
  A2: verifyFormats,
  async F2(ctx) {
    await verifyNavigation(ctx);
    await verifyObservations(ctx);
  },
  A1: verifyOnboarding,
  A3: verifyQueries,
  A4: verifyInvalid,
  A5: verifyFreshness,
};

if (import.meta.main) {
  const { report, outputDir } = await runVerification({ checks: releaseChecks });
  console.log(report.status + ' · ' + outputDir + '/summary.md');
  if (report.status !== 'PASS') process.exitCode = 1;
}
