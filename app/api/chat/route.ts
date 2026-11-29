import { NextRequest, NextResponse } from "next/server";
import { buildErrorResponse, readBoundedJsonBody } from "@/lib/server/api-boundary";
import { createDefaultChatDeps, runChatPipeline } from "@/lib/server/chat-runner";
import type { ChatResponse } from "@/types";

export async function POST(request: NextRequest) {
  try {
    const bodyResult = await readBoundedJsonBody(request);
    if (!bodyResult.ok) {
      return buildErrorResponse(bodyResult.errorCode);
    }

    const deps = createDefaultChatDeps(process.env.GEMINI_API_KEY);
    const result = await runChatPipeline(bodyResult.data, deps, request.signal);

    if (!result.ok) {
      return buildErrorResponse(result.errorCode, result.safeMessage);
    }

    return NextResponse.json<ChatResponse>({
      success: true,
      message: result.message,
    });
  } catch {
    return buildErrorResponse("internal_error");
  }
}
