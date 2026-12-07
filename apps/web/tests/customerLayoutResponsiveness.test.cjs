const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const test = require('node:test')

const customerRoot = path.resolve(__dirname, '../src/features/customer')
const historyTsx = fs.readFileSync(path.join(customerRoot, 'pages/DeliveryHistoryPage.tsx'), 'utf8')
const historyCss = fs.readFileSync(path.join(customerRoot, 'pages/DeliveryHistoryPage.css'), 'utf8')
const dashboardCss = fs.readFileSync(path.join(customerRoot, 'pages/CustomerDashboard.css'), 'utf8')

test('delivery history has fixed-width columns and intentional narrow-screen scrolling', () => {
  assert.match(historyTsx, /<colgroup>[\s\S]*customer-deliveries-column--tracking[\s\S]*customer-deliveries-column--destination[\s\S]*customer-deliveries-column--created[\s\S]*customer-deliveries-column--status[\s\S]*customer-deliveries-column--actions[\s\S]*<\/colgroup>/)
  assert.match(historyCss, /\.customer-deliveries-table\s*\{[^}]*table-layout:\s*fixed/s)
  assert.match(historyCss, /\.customer-deliveries-column--tracking\s*\{\s*width:\s*18%/)
  assert.match(historyCss, /\.customer-deliveries-column--destination\s*\{\s*width:\s*31%/)
  assert.match(historyCss, /\.customer-deliveries-table-scroll\s*\{[^}]*overflow-x:\s*auto/s)
  assert.match(historyCss, /\.customer-deliveries-row-link\s*\{[^}]*overflow-wrap:\s*anywhere/s)
  assert.match(historyTsx, /<button[^>]*className="customer-deliveries-receipt-button"[^>]*type="button"[\s\S]*onClick=\{\(\) => void downloadReceipt\(\)\}/)
  assert.match(historyCss, /\.customer-deliveries-action-cell\s*\{[^}]*z-index:\s*1/s)
})

test('dashboard grid and delivery content can shrink and wrap without crossing card boundaries', () => {
  assert.match(dashboardCss, /\.customer-dashboard__main-grid\s*\{[^}]*grid-template-columns:\s*minmax\(0,\s*1fr\) minmax\(0,\s*330px\)/s)
  assert.match(dashboardCss, /\.customer-dashboard__left-col,[\s\S]*?\.customer-dashboard__right-col\s*\{\s*min-width:\s*0/)
  assert.match(dashboardCss, /\.delivery-card__tracking-number\s*\{[^}]*overflow-wrap:\s*anywhere/s)
  assert.match(dashboardCss, /\.delivery-card__destination\s*\{[^}]*overflow-wrap:\s*anywhere/s)
  assert.match(dashboardCss, /\.stepper-label-box\s*\{[^}]*white-space:\s*normal/s)
  assert.match(dashboardCss, /@media\s*\(max-width:\s*1100px\)[\s\S]*?\.customer-dashboard__main-grid\s*\{\s*grid-template-columns:\s*minmax\(0,\s*1fr\)/)
})
