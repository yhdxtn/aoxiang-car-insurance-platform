const STOP_STATUSES = new Set(["UPLOAD_FAILED", "ATTACH_UNKNOWN", "STALE"]);

/** Send selected attachments one at a time; an uncertain item is never replayed. */
export async function sendAttachmentBatch(files, sendOne) {
  let sent = 0;
  for (let index = 0; index < files.length; index++) {
    let result;
    try {
      result = await sendOne(files[index], index + 1, files.length);
    } catch (error) {
      return {
        status: "UPLOAD_FAILED",
        sent,
        failedIndex: index,
        remaining: files.slice(index + 1),
        error,
      };
    }
    if (STOP_STATUSES.has(result?.status)) {
      return {
        status: result.status,
        sent,
        failedIndex: index,
        remaining: files.slice(index + 1),
      };
    }
    sent++;
  }
  return { status: "SENT", sent, remaining: [] };
}
