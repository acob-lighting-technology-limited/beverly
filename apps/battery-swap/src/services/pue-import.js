const MAX_ROWS = 500;

function parseCsvLine(line) {
  const cells = [];
  let value = "";
  let quoted = false;
  for (let index = 0; index < line.length; index += 1) {
    const char = line[index];
    if (char === '"' && quoted && line[index + 1] === '"') { value += '"'; index += 1; }
    else if (char === '"') quoted = !quoted;
    else if (char === "," && !quoted) { cells.push(value.trim()); value = ""; }
    else value += char;
  }
  cells.push(value.trim());
  return cells;
}

export async function parsePueImport(file, resource) {
  if (!file || file.size > 2 * 1024 * 1024) throw new Error("Choose a CSV file smaller than 2 MB.");
  const lines = (await file.text()).replace(/^\uFEFF/, "").split(/\r?\n/).filter((line) => line.trim());
  if (lines.length < 2) throw new Error("The CSV needs a header and at least one data row.");
  if (lines.length - 1 > MAX_ROWS) throw new Error(`Import at most ${MAX_ROWS} rows at a time.`);
  const headers = parseCsvLine(lines[0]).map((value) => value.toLowerCase().replace(/[\s-]+/g, "_"));
  const raw = lines.slice(1).map((line) => Object.fromEntries(headers.map((header, index) => [header, parseCsvLine(line)[index] ?? ""])));
  if (resource === "riders") return raw.map((row) => ({
    fullName: row.full_name, phone: row.phone, email: row.email || null, address: row.address || null,
    siteId: row.site_id || null, beverlyCustomerId: row.beverly_customer_id || null, notes: row.notes || null,
    status: row.status || "active",
  }));
  if (resource === "appliance-units") return raw.map((row) => ({
    typeId: row.type_id, serialNumber: row.serial_number, stationId: row.station_id || null,
    status: row.status || "in_stock", notes: row.notes || null,
  }));
  throw new Error("Imports are available for riders and appliance units only.");
}

export function importTemplate(resource) {
  return resource === "riders"
    ? "full_name,phone,email,address,site_id,beverly_customer_id,status,notes\n"
    : "type_id,serial_number,station_id,status,notes\n";
}
