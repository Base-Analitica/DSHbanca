import { z } from "zod"
import { defineBancaTool } from "../lib/tool"
import { loadConfig } from "../lib/config"
import { loadCanonicalLatexManuscript } from "../lib/latex_loader"
import { planExhaustiveAnalysisBatches } from "../lib/analysis_coverage"
import { AnalysisFindingsStoreError, loadAnalysisFindings } from "../lib/state"
import { evidenceFailure, resolveFindingEvidence } from "../lib/finding_evidence"

const id = z.string().regex(/^[a-f0-9]{64}$/)

function lookup(root: string, planId: string, findingId: string) {
  if (!id.safeParse(planId).success || !id.safeParse(findingId).success) return evidenceFailure("invalid_provenance")
  if (typeof root !== "string" || !root.trim()) return evidenceFailure("source_unavailable")
  try {
    // Establish membership before reporting drift. Never take a file path from the caller.
    const store = loadAnalysisFindings(root, planId)
    if (!store) return evidenceFailure("source_unavailable")
    const matches = store.findings.filter(f => f.findingId === findingId)
    if (matches.length !== 1) return evidenceFailure("invalid_provenance")
    const config = loadConfig(root)
    const manuscript = loadCanonicalLatexManuscript(root, config)
    if (!manuscript.complete) return evidenceFailure("source_unavailable")
    if (store.manuscriptFingerprint !== manuscript.fingerprint) return evidenceFailure("stale_manuscript")
    const plan = planExhaustiveAnalysisBatches(manuscript, config.analysis.maxCharactersPerBatch)
    return resolveFindingEvidence(manuscript, plan, matches[0])
  } catch (error) {
    // No filesystem details, private paths or unvalidated finding text in refusals.
    return evidenceFailure(error instanceof AnalysisFindingsStoreError && error.code === "invalid_findings_store"
      ? "invalid_provenance" : "source_unavailable")
  }
}

export const bancaEvidencia = defineBancaTool({
  description: "Read original lines and bounded context for a stored finding in this workspace. Verifies source only, not academic merit.",
  args: {
    planId: id.describe("Plan SHA-256 from the audit receipt"),
    findingId: id.describe("Finding SHA-256 in that plan"),
  },
  execute: async ({ planId, findingId }, ctx) => JSON.stringify(lookup(ctx?.directory, planId, findingId)),
})
