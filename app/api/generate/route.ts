import { NextRequest, NextResponse } from "next/server";
import { buildErrorResponse, readBoundedJsonBody } from "@/lib/server/api-boundary";
import {
  createDefaultGenerationDeps,
  runGenerationPipeline,
} from "@/lib/server/generation-runner";
import type { GenerateResponse } from "@/types";

export async function POST(request: NextRequest) {
  try {
    const bodyResult = await readBoundedJsonBody(request);
    if (!bodyResult.ok) {
      return buildErrorResponse(bodyResult.errorCode);
    }

    const deps = createDefaultGenerationDeps(process.env.GEMINI_API_KEY);
    const result = await runGenerationPipeline(bodyResult.data, deps, request.signal);

    if (!result.ok) {
      return buildErrorResponse(result.errorCode, result.safeMessage);
    }

    return NextResponse.json<GenerateResponse>({
      success: true,
      data: result.data,
    });
  } catch {
    return buildErrorResponse("internal_error");
  }
}
