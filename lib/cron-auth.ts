export function rejectUnauthorizedCron(request: Request): Response | null {
  const secret = process.env.CRON_SECRET;
  if (secret && request.headers.get("authorization") === "Bearer " + secret) return null;
  return Response.json({ error: "Unauthorized" }, { status: 401 });
}
