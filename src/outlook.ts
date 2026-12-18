/**
 * Shows an email in classic Outlook, found by its internet message id.
 * The server asks Outlook through PowerShell (from WSL or Windows); the lookup only reads and displays.
 */
export type OutlookRun = (id: string) => Promise<boolean>;

/** An internet message id: <local@domain>, with no quotes, spaces or shell characters. */
export function validMessageId(id: unknown): id is string {
  return typeof id === "string" && id.length <= 300 && /^<[^<>\s'"`$;&|()]+@[^<>\s'"`$;&|()]+>$/.test(id);
}

/** Open the message through the runner; an id that is not valid never reaches it. */
export async function openMessage(id: unknown, run: OutlookRun): Promise<boolean> {
  return validMessageId(id) ? run(id) : false;
}

const SCRIPT = `
$id = $env:TM_MSGID
$ol = [Runtime.InteropServices.Marshal]::GetActiveObject('Outlook.Application')
$filter = '@SQL="http://schemas.microsoft.com/mapi/proptag/0x1035001F" = ''' + $id + ''''
function Find($folder) {
  $hit = $folder.Items.Find($filter)
  if ($hit) { return $hit }
  foreach ($sub in $folder.Folders) { $hit = Find $sub; if ($hit) { return $hit } }
  return $null
}
$hit = Find $ol.Session.GetDefaultFolder(6)
if (-not $hit) { $hit = Find $ol.Session.DefaultStore.GetRootFolder() }
if ($hit) {
  $i = $hit.GetInspector
  $i.Display()
  if ($i.WindowState -eq 1) { $i.WindowState = 2 }
  $i.Activate()
  # Windows keeps a background process from taking focus; AppActivate by window title brings it to the front.
  [void](New-Object -ComObject WScript.Shell).AppActivate($i.Caption)
  'OK'
} else { 'NOTFOUND' }
`;

/** The real runner: classic Outlook must be open. The id travels in an environment variable, never in the command text. */
export const powershellOutlookRun: OutlookRun = async (id) => {
  const proc = Bun.spawn(["powershell.exe", "-NoProfile", "-NonInteractive", "-EncodedCommand", Buffer.from(SCRIPT, "utf16le").toString("base64")], {
    cwd: process.platform === "win32" ? undefined : "/mnt/c",
    env: { ...process.env, TM_MSGID: id, WSLENV: `${process.env.WSLENV ? process.env.WSLENV + ":" : ""}TM_MSGID` },
    stdin: "ignore",
    stdout: "pipe",
    stderr: "ignore",
  });
  const out = await new Response(proc.stdout).text();
  await proc.exited;
  return out.includes("OK");
};
