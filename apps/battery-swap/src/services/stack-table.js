/** Labels each cell with its column heading so a table can stack into cards on a phone. */
function label(table) {
  const heads = [...table.querySelectorAll("thead th")].map((th) => th.textContent.trim());
  for (const row of table.querySelectorAll("tbody tr")) {
    [...row.children].forEach((cell, index) => { cell.dataset.label = heads[index] ?? ""; });
  }
}
export const vStackTable = {
  mounted(table) { table.classList.add("reg-table--stack"); label(table); },
  updated: label
};
