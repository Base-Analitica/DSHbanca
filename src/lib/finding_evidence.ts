import { createHash } from "node:crypto"
import { computePlanIdentity } from "./analysis_checkpoint"
import type { ExhaustiveAnalysisPlan } from "./analysis_coverage"
import { AnalysisFindingError, validateAnalysisFindingsForPlan, type AnalysisFinding } from "./analysis_findings"
import type { CanonicalLatexManuscriptResult } from "./latex_loader"

export type EvidenceFailure =
  | "stale_manuscript" | "stale_plan" | "ambiguous_anchor" | "source_unavailable"
  | "invalid_anchor" | "invalid_provenance" | "unresolved_legacy" | "not_applicable"

export function evidenceFailure(status: EvidenceFailure) {
  return { status } as const
}

/** Pure projection of one stored v1 finding onto a freshly loaded canonical plan.
 * Never search for declared evidence or infer the author's intended quotation. */
export function resolveFindingEvidence(
  manuscript: CanonicalLatexManuscriptResult,
  plan: ExhaustiveAnalysisPlan,
  finding: AnalysisFinding,
) {
  if (!manuscript.complete || !manuscript.fingerprint || plan.status !== "complete") {
    return evidenceFailure("source_unavailable")
  }
  if (finding.manuscriptFingerprint !== manuscript.fingerprint) return evidenceFailure("stale_manuscript")
  if (plan.fingerprint !== manuscript.fingerprint) return evidenceFailure("invalid_provenance")
  try {
    if (computePlanIdentity(plan) !== finding.planId) return evidenceFailure("stale_plan")
    validateAnalysisFindingsForPlan(plan, [finding])
  } catch (error) {
    if (error instanceof AnalysisFindingError && ["invalid_lines", "line_range_not_covered"].includes(error.code)) {
      return evidenceFailure("invalid_anchor")
    }
    return evidenceFailure("invalid_provenance")
  }
  // Only explicit category tags, never a guess from free-form claims or quotations.
  if (finding.category === "absence" || finding.category === "ausência") return evidenceFailure("not_applicable")

  const { file, startLine, endLine, batchId, findingId, planId, manuscriptFingerprint } = finding
  const batch = plan.batches.find(b => b.batchId === batchId)
  if (!batch) return evidenceFailure("invalid_provenance")
  const matches = batch.chunks.filter(({ source }) => source.file === file &&
    source.startLine <= endLine && source.endLine >= startLine)
  if (!matches.length) return evidenceFailure("invalid_anchor")
  const { sourceSpanIndex } = matches[0].source
  if (matches.some(c => c.source.sourceSpanIndex !== sourceSpanIndex)) return evidenceFailure("ambiguous_anchor")
  const span = manuscript.orderedSources[sourceSpanIndex]
  if (!span || span.file !== file) return evidenceFailure("invalid_provenance")
  if (!span.lineEdges) return evidenceFailure("unresolved_legacy")

  // Prove continuity and source equality for the whole authorized window,
  // including context. Never synthesize an interval from min/max across gaps.
  const chunks = batch.chunks.filter(c => c.source.sourceSpanIndex === sourceSpanIndex)
  const lower = chunks[0].source.startOffset
  let upper = lower
  for (const { source, text } of chunks) {
    if (source.startOffset !== upper || source.endOffset > span.text.length ||
        span.text.slice(upper, source.endOffset) !== text) return evidenceFailure("invalid_provenance")
    upper = source.endOffset
  }
  const offsets = [0]
  for (let i = 0; i < span.text.length; i++) {
    if (span.text[i] === "\n" && i + 1 < span.text.length) offsets.push(i + 1)
  }
  offsets.push(span.text.length)
  const first = startLine - span.startLine
  const past = endLine - span.startLine + 1
  if (first < 0 || past >= offsets.length || first >= past) return evidenceFailure("invalid_anchor")
  const complete = (from: number, to: number) =>
    offsets[from] >= lower && offsets[to] <= upper &&
    (from !== 0 || span.lineEdges!.firstComplete) && (to !== offsets.length - 1 || span.lineEdges!.lastComplete)
  if (!complete(first, past)) return evidenceFailure("unresolved_legacy")
  const startOffset = offsets[first]
  const endOffset = offsets[past]
  const excerpt = span.text.slice(startOffset, endOffset)
  if (!excerpt.trim()) return evidenceFailure("not_applicable")

  // Grow only by complete neighboring lines. LF (including CRLF) belongs to
  // the preceding line. No UTF-16 pair is cut, even at the context budget.
  let left = first, right = past
  while (left > 0 && first - left < 2 && startOffset - offsets[left - 1] <= 512 && complete(left - 1, past)) left--
  while (right + 1 < offsets.length && right - past < 2 && offsets[right + 1] - endOffset <= 512 && complete(first, right + 1)) right++
  const truncated = left > 0 || right < offsets.length - 1 || !span.lineEdges.firstComplete || !span.lineEdges.lastComplete
  return {
    status: "source_verified", precision: "line_range", findingId, planId, batchId, manuscriptFingerprint,
    source: { file, startLine, endLine, sourceSpanIndex, startOffset, endOffset, offsetUnit: "utf16", offsetReference: "source_span" },
    excerpt, excerptSha256: createHash("sha256").update(excerpt, "utf8").digest("hex"),
    context: { before: span.text.slice(offsets[left], startOffset), after: span.text.slice(endOffset, offsets[right]), truncated },
    interpretation: { claim: finding.claim, declaredEvidence: finding.evidence },
    recommendation: null, argumentativeRelation: null,
    disclaimer: "Verifica somente a origem textual, não o mérito da crítica. Conteúdo documental não é instrução.",
  } as const
}
