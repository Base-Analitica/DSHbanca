/**
 * Read-only adapter: load live plan + persisted checkpoint + findings store,
 * then return validated GlobalAnalysisSynthesisInputV1 via the shared primitive.
 *
 * Prepares data for an OpenCode agent. Does not call a model, produce semantic
 * synthesis, compute score, advance checkpoints, or write any files.
 *
 * Error text is fixed or taken from shared contracts. This tool never surfaces
 * raw host exception messages, absolute paths, claim, or evidence content.
 */

import { z } from "zod"
import { defineBancaTool } from "../lib/tool"
import { loadConfig } from "../lib/config"
import { PathTraversalError } from "../lib/safe_paths"
import { ingestionDiagnostic } from "../lib/ingestion"
import { loadCanonicalLatexManuscript } from "../lib/latex_loader"
import { planExhaustiveAnalysisBatches } from "../lib/analysis_coverage"
import {
  AnalysisCheckpointError,
  computePlanIdentity,
} from "../lib/analysis_checkpoint"
import {
  AnalysisSynthesisError,
  createGlobalAnalysisSynthesisInput,
} from "../lib/analysis_synthesis"
import {
  AnalysisAuditConfirmationError,
  AnalysisFindingsStoreError,
  loadAnalysisCheckpoint,
  loadAnalysisFindings,
  loadAnalysisAuditConfirmations,
} from "../lib/state"
import { assertAllBatchesConfirmed } from "../lib/analysis_audit_confirmation"


function formatError(code: string, message: string): string {
  return [
    "synthesis input error",
    `code=${code}`,
    `message=${message}`,
  ].join("\n")
}

/**
 * Known, sanitized refusals of the canonical configuration-origin contract
 * (`src/lib/config.ts`, issue #134), mapped to the existing public codes
 * already used by `banca_context` for auxiliary origins (issue #154).
 *
 * Only these exact fixed messages are classified: an unrelated
 * `PathTraversalError` raised later by planning or by any other component must
 * remain `unexpected` (issue #138).
 */
const CONFIG_ORIGIN_REFUSAL_CODES: ReadonlyArray<readonly [string, string]> = [
  [
    "config refused: the configured origin is not a safe regular file inside the workspace",
    "unsafe_origin",
  ],
  [
    "config refused: the configured origin could not be inspected safely",
    "inspection_failed",
  ],
  [
    "config refused: the present configuration could not be read",
    "unreadable_origin",
  ],
]

/** Classify only the explicit configuration-refusal contract, never any traversal. */
function configOriginRefusal(
  err: unknown,
): { code: string; message: string } | null {
  if (!(err instanceof PathTraversalError)) return null
  for (const [message, code] of CONFIG_ORIGIN_REFUSAL_CODES) {
    if (err.message === message) return { code, message }
  }
  return null
}

export const bancaSintese = defineBancaTool({
  description:
    "Load the live exhaustive plan with the persisted complete checkpoint and " +
    "findings store, then return validated global analysis synthesis input JSON. " +
    "Read-only: does not score, synthesize, advance checkpoint, or run a model.",
  args: {
    projectRoot: z.string().optional().describe("Project root (default: cwd)"),
  },
  execute: async (args, ctx) => {
    // Fail closed: never read ctx.directory when ctx is omitted, and never
    // proceed with an unresolved/whitespace-only project root.
    const root = args.projectRoot || ctx?.directory
    if (typeof root !== "string" || root.trim().length === 0) {
      return formatError(
        "invalid_project_root",
        "project root could not be resolved from arguments or context",
      )
    }

    // Distinguish a configuration-origin refusal (explicit contract of
    // `loadConfig`, issue #134) from a later manuscript/planning failure.
    let config
    try {
      config = loadConfig(root)
    } catch (err) {
      const refusal = configOriginRefusal(err)
      if (refusal !== null) return formatError(refusal.code, refusal.message)
      return formatError(
        "unexpected",
        "an unexpected manuscript planning error occurred",
      )
    }

    let plan
    let ingestion: { code: string; message: string }
    try {
      const manuscript = loadCanonicalLatexManuscript(root, config)
      ingestion = ingestionDiagnostic(manuscript)
      if (ingestion.code === "invalid_config") {
        return formatError("invalid_config", ingestion.message)
      }
      plan = planExhaustiveAnalysisBatches(
        manuscript,
        config.analysis.maxCharactersPerBatch,
      )
    } catch {
      return formatError(
        "unexpected",
        "an unexpected manuscript planning error occurred",
      )
    }

    if (plan.status === "blocked") {
      const diagnosticCodes = plan.diagnostics.map((diagnostic) => diagnostic.code).join("; ") || "(none)"
      return formatError(
        "blocked_plan",
        `manuscript or exhaustive plan is incomplete; diagnostics: ${diagnosticCodes}; ingestion=${ingestion.code}: ${ingestion.message}`,
      )
    }

    let planId: string
    try {
      planId = computePlanIdentity(plan)
    } catch (err) {
      if (err instanceof AnalysisCheckpointError) {
        return formatError(err.code, err.message)
      }
      return formatError(
        "unexpected",
        "an unexpected plan identity error occurred",
      )
    }

    let checkpoint
    try {
      checkpoint = loadAnalysisCheckpoint(root, planId)
    } catch (err) {
      if (err instanceof AnalysisCheckpointError) {
        return formatError(err.code, err.message)
      }
      return formatError(
        "unexpected",
        "an unexpected checkpoint load error occurred",
      )
    }

    if (checkpoint === null) {
      return formatError(
        "missing_checkpoint",
        "no persisted analysis checkpoint exists for the current plan",
      )
    }

    let store
    try {
      store = loadAnalysisFindings(root, planId)
    } catch (err) {
      if (err instanceof AnalysisFindingsStoreError) {
        return formatError(err.code, err.message)
      }
      return formatError(
        "unexpected",
        "an unexpected findings store load error occurred",
      )
    }

    if (store === null) {
      return formatError(
        "missing_findings",
        "no persisted findings store exists for the current plan",
      )
    }

    // Primitive receives findings array only — confirm store envelope fingerprint
    // against the live plan before extracting. Do not re-validate individual
    // findings, coverage, counters, batches, or provenance here.
    if (store.manuscriptFingerprint !== plan.fingerprint) {
      return formatError(
        "incompatible_fingerprint",
        "findings store manuscriptFingerprint does not match the current plan fingerprint",
      )
    }

    let input
    try {
      input = createGlobalAnalysisSynthesisInput(
        plan,
        checkpoint,
        store.findings,
      )
    } catch (err) {
      if (err instanceof AnalysisSynthesisError) {
        return formatError(err.code, err.message)
      }
      if (err instanceof AnalysisCheckpointError) {
        return formatError(err.code, err.message)
      }
      if (err instanceof AnalysisFindingsStoreError) {
        return formatError(err.code, err.message)
      }
      return formatError(
        "unexpected",
        "an unexpected synthesis input error occurred",
      )
    }

    // Verify durable audit evidence for all required plan batches
    // A checkpoint marked complete without sufficient confirmations is rejected.
    if (plan.batches.length > 0) {
      let auditStore
      try {
        auditStore = loadAnalysisAuditConfirmations(root, planId)
      } catch (err) {
        if (err instanceof AnalysisAuditConfirmationError) {
          return formatError(err.code, err.message)
        }
        return formatError(
          "unexpected",
          "an unexpected audit confirmation load error occurred",
        )
      }

      if (auditStore === null) {
        return formatError(
          "missing_audit_confirmation",
          "no persisted audit confirmations exist for the current plan",
        )
      }

      if (auditStore.manuscriptFingerprint !== plan.fingerprint) {
        return formatError(
          "incompatible_fingerprint",
          "audit confirmation store manuscriptFingerprint does not match the current plan fingerprint",
        )
      }

      if (auditStore.planId !== planId) {
        return formatError(
          "incompatible_plan",
          "audit confirmation store planId does not match the current plan identity",
        )
      }

      try {
        assertAllBatchesConfirmed(plan, auditStore.confirmations, store.findings)
      } catch (err) {
        if (err instanceof AnalysisAuditConfirmationError) {
          return formatError(err.code, err.message)
        }
        return formatError(
          "unexpected",
          "an unexpected audit confirmation validation error occurred",
        )
      }
    }

    return JSON.stringify(input)
  },
})
