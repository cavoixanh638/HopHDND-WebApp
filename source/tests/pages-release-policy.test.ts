import {describe,it,expect} from 'vitest';
import {execFileSync} from 'node:child_process';
import {readFileSync} from 'node:fs';
import {fileURLToPath} from 'node:url';

describe('GitHub Pages automatic publishing and legacy scope policy',()=>{
  it('passes standalone Node policy regression matrix before allowing a UI release',()=>{
    const cwd=fileURLToPath(new URL('../',import.meta.url));
    const output=execFileSync(process.execPath,
      ['--test','scripts/pages-release-policy.check.mjs'],
      {cwd,encoding:'utf8',timeout:12000});
    expect(output).toMatch(/fail\s+0/);
  });
  it('verifies run-scoped owner dispatch and rejects any non-owner approval',()=>{
    const cwd=fileURLToPath(new URL('../',import.meta.url));
    const output=execFileSync(process.execPath,
      ['--test','scripts/pages-release-approval.check.mjs'],
      {cwd,encoding:'utf8',timeout:12000});
    expect(output).toMatch(/fail\s+0/);
  });
  it('automatically publishes main changes without per-SHA owner approval',()=>{
    const workflow=readFileSync(new URL('../../.github/workflows/publish-pages.yml',import.meta.url),'utf8');
    expect(workflow).toContain('branches: [main]');
    expect(workflow).toContain('Select QA from the last published source (no manual approval)');
    expect(workflow).toContain('git merge-base --is-ancestor');
    expect(workflow).not.toContain('HOPHDND_PAGES_APPROVED_MAIN_SHA');
    expect(workflow).not.toContain('pages-release-approval.mjs');
    expect(workflow).not.toContain('needs.release-gate');
    expect(workflow).toContain('if [ "$(git rev-parse origin/main)" != "$GITHUB_SHA" ]');
  });
  it('allows only the reviewed, exact-SHA one-time UI migration; preserves guarded future edits',()=>{
    const policy=readFileSync(new URL('../scripts/pages-release-policy.mjs',import.meta.url),'utf8');
    const workflow=readFileSync(new URL('../../.github/workflows/publish-pages.yml',import.meta.url),'utf8');
    expect(policy).toContain('isVettedSingleTableUi(commit,baseline)');
    expect(policy).toContain('isScopedAutopublishMigration(commit,baseline)');
    expect(policy).toContain('new Set(files).size===set.size');
    expect(policy).toContain("commit.sha===reviewedUiTransition.uiCommit");
    expect(policy).toContain("commit.parent===reviewedUiTransition.uiCommit");
    expect(workflow).toContain('node scripts/smoke-pages-browser.mjs');
    // The publish job builds compact QA only, while full browser smoke
    // requires a separately isolated dist-pages-test HTML entrypoint.
    const smoke=readFileSync(new URL('../scripts/smoke-pages-browser.mjs',import.meta.url),'utf8');
    expect(smoke).toContain("const appRoot=resolve('dist-pages-test')");
    expect(smoke).toContain("['run','build:pages:test']");
    expect(smoke).toContain('BROWSER_PAGES_TEST_ARTIFACT_AUTO_BUILT_PASS');
    expect(smoke).toContain("if(error?.code!=='ENOENT')throw error;");
  });
  it('keeps Spark cutover, scoped QA, Rules hash, exact-source and public-only build gates',()=>{
    const flow=readFileSync(new URL('../../.github/workflows/publish-pages.yml',import.meta.url),'utf8');
    expect(flow).toContain("vars.HOPHDND_SPARK_PRODUCTION_CONFIRMED == 'true'");
    expect(flow).toContain('npm run typecheck');
    expect(flow).toContain('npm test');
    expect(flow).toContain('--suite verify-full --from "$baseline"');
    expect(flow).toContain('HOPHDND_STATUS_CAS_APPROVED_RULES_SHA256');
    expect(flow).toContain('git merge-base --is-ancestor "$baseline" "$GITHUB_SHA"');
    expect(flow).not.toContain('HOPHDND_PAGES_APPROVED_MAIN_SHA');
    expect(flow).not.toContain('pages-release-approval.mjs');
    expect(flow).toContain('npm run test:spark');
    expect(flow).toContain('npm run build:spark');
    expect(flow).toContain('npm run build:compact:qa');
    expect(flow).toContain('node scripts/pr95-v5-l1-dropdown-browser.mjs');
    expect(flow).not.toContain('firebase deploy');
    // Checkout credentials must not be saved for any untrusted npm/QA code.
    expect(flow).toContain('persist-credentials: false');
    expect(flow).not.toContain('persist-credentials: true');
    expect(flow).toContain('RELEASE_PUSH_TOKEN: ${{ secrets.GITHUB_TOKEN }}');
    expect(flow).toContain('push origin HEAD:main');
    expect(flow).not.toContain('npm run build:spark:operator');
  });
});
