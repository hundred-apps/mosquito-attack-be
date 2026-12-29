import type { Request, Response, NextFunction, ErrorRequestHandler } from "express";

export function notFoundHandler(_req: Request, res: Response): void {
  res.status(404).json({
    error: "NOT_FOUND",
    message: "Endpoint not found.",
  });
}

export const errorHandler: ErrorRequestHandler = (
  err: unknown,
  _req: Request,
  res: Response,
  _next: NextFunction
): void => {
  if (
    err instanceof SyntaxError &&
    typeof err === "object" &&
    err !== null &&
    "status" in err &&
    (err as { status?: unknown }).status === 400
  ) {
    res.status(400).json({
      error: "VALIDATION_ERROR",
      message: "Malformed JSON body.",
    });
    return;
  }

  if (
    typeof err === "object" &&
    err !== null &&
    "type" in err &&
    (err as { type?: unknown }).type === "entity.too.large"
  ) {
    res.status(413).json({
      error: "PAYLOAD_TOO_LARGE",
      message: "Request body exceeds maximum size.",
    });
    return;
  }

  console.error("Unhandled request error:", err instanceof Error ? err.message : "unknown error");
  res.status(500).json({
    error: "INTERNAL_ERROR",
    message: "Internal server error.",
  });
};
