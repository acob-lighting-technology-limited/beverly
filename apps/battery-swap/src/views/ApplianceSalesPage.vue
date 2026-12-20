<template>
  <section class="reg sales-page" :aria-label="repayments ? 'Appliance repayments' : 'Appliance sales'" :data-testid="repayments ? 'appliance-repayments-page' : 'appliance-sales-page'">
    <header class="reg-head">
      <div>
        <h1 class="reg-title">{{ repayments ? 'Appliance repayments' : 'Appliance sales' }}</h1>
        <p class="reg-blurb">{{ repayments ? 'Find a repayment plan, review the schedule and arrears, and collect or verify payments.' : 'Track appliance sales, deposits and outstanding balances.' }}</p>
      </div>
      <div class="sales-row-actions">
      <button type="button" class="reg-btn" data-testid="open-recovery-worklist" @click="openRecoveryWorklist">Recovery worklist</button>
      <button v-if="canReviewFinance" type="button" class="reg-btn" data-testid="open-finance-exceptions" @click="openFinanceExceptions">Finance exceptions</button>
      <button v-if="canSell && !repayments" type="button" class="reg-btn reg-btn--primary" data-testid="asale-add" @click="openSell">Sell an appliance</button>
      </div>
    </header>

    <div class="reg-tools sales-filters">
      <input v-model="accountSearch" type="search" class="reg-input" :aria-label="repayments ? 'Search repayment accounts' : 'Search appliance sales'" placeholder="Customer, phone, meter, station or serial number" maxlength="80" :data-testid="repayments ? 'repayment-search' : 'asale-search'" />
      <label class="reg-search">
        <span class="reg-sr">Filter by status</span>
        <select v-model="statusFilter" class="reg-input" :disabled="overdueOnly" data-testid="asale-filter" @change="page = 1; reload()">
          <option value="">{{ repayments ? 'All plans' : 'All sales' }}</option>
          <option value="active">Active</option>
          <option value="completed">Completed</option>
          <option value="repossessed">Repossessed</option>
          <option value="cancelled">Cancelled</option>
        </select>
      </label>
      <select v-model="typeFilter" class="reg-input" aria-label="Filter by appliance" data-testid="asale-type-filter" @change="page = 1; reload()">
        <option value="">All appliances</option><option v-for="option in registry.optionList('appliance-types')" :key="option.id" :value="option.id">{{ option.label }}</option>
      </select>
      <div class="sales-filter-meta">
        <label class="sales-overdue"><input v-model="overdueOnly" type="checkbox" data-testid="asale-overdue-filter" @change="if (overdueOnly) statusFilter = 'active'; page = 1; reload()" /> Overdue only</label>
        <span class="reg-count" role="status" data-testid="asale-result-count">
          {{ salesBusy ? (store.sales.items.length ? 'Updating results…' : 'Loading results…') : store.salesError ? 'Results unavailable' : store.sales.total + (repayments ? (store.sales.total === 1 ? ' plan' : ' plans') : (store.sales.total === 1 ? ' sale' : ' sales')) }}
        </span>
      </div>
    </div>

    <p v-if="toast" class="reg-toast" role="status" data-testid="asale-toast">{{ toast }}</p>
    <div v-if="store.salesError" class="reg-alert" role="alert" data-testid="asale-error">
      <span>{{ store.salesError }}</span>
      <button type="button" class="reg-btn" data-testid="asale-retry" @click="reload">Try again</button>
    </div>

    <div class="sales-results" :aria-busy="salesBusy">
      <div class="sales-progress" aria-hidden="true">
        <span v-if="salesBusy" data-testid="asale-loading-progress" />
      </div>
      <div v-if="salesBusy || store.sales.items.length" class="reg-table-wrap sales-table-wrap" :class="{ 'is-refreshing': salesBusy && store.sales.items.length }">
        <table class="reg-table sales-table" :aria-label="repayments ? 'Repayment plans' : 'Appliance sales'">
          <thead>
            <tr>
              <th v-for="column in saleColumns" :key="column.key" :class="'sale-cell--' + column.key" scope="col">{{ column.label }}</th>
            </tr>
          </thead>
          <tbody v-if="salesBusy && !store.sales.items.length" data-testid="asale-skeleton" aria-hidden="true">
            <tr v-for="row in 3" :key="row" class="sale-skeleton-row">
              <td v-for="column in saleColumns" :key="column.key" :class="'sale-cell--' + column.key">
                <span class="reg-skeleton" />
                <span v-if="column.key === 'customer' || column.key === 'appliance'" class="reg-skeleton sale-skeleton-secondary" />
              </td>
            </tr>
          </tbody>
          <tbody v-else>
            <tr v-for="sale in store.sales.items" :key="sale.id" :data-testid="'asale-row-' + sale.id">
              <td class="sale-cell--customer">
                <div class="reg-person"><span class="reg-avatar" aria-hidden="true">{{ initials(sale.customers?.full_name) }}</span><div>
                <strong>{{ sale.customers?.full_name ?? 'Customer unavailable' }}</strong>
                <small v-if="sale.customers?.phone || sale.meter_id || sale.station_id" class="sale-secondary">{{ [sale.customers?.phone, sale.meter_id ? 'Meter ' + sale.meter_id : '', sale.station_id ? 'Station ' + sale.station_id : ''].filter(Boolean).join(' · ') }}</small>
                </div></div>
              </td>
              <td class="sale-cell--appliance">
                <span>{{ sale.pue_appliances?.pue_appliance_types?.name ?? 'Appliance unavailable' }}</span>
                <small v-if="sale.pue_appliances?.serial_number" class="sale-secondary">{{ sale.pue_appliances.serial_number }}</small>
              </td>
              <td class="sale-cell--price"><span class="sale-mobile-label">Price</span>{{ nairaFromMinor(sale.total_minor) }}</td>
              <td class="sale-cell--paid"><span class="sale-mobile-label">Paid</span>{{ nairaFromMinor(sale.paidMinor) }}<progress v-if="sale.total_minor > 0" class="reg-meter" :max="sale.total_minor" :value="sale.paidMinor" :aria-label="Math.round((sale.paidMinor / sale.total_minor) * 100) + '% paid'" /></td>
              <td class="sale-cell--balance">
                <span class="sale-mobile-label">Balance</span><strong>{{ nairaFromMinor(sale.balanceMinor) }}</strong>
                <small v-if="repayments && sale.status === 'active' && overdueBalance(sale)" class="sale-secondary app-overdue">{{ nairaFromMinor(overdueBalance(sale)) }} overdue</small>
              </td>
              <td class="sale-cell--due">
                <span class="sale-mobile-label">Next payment</span>
                <span v-if="nextInstalment(sale)" :class="{ 'app-overdue': isOverdue(nextInstalment(sale)) }">{{ formatDue(nextInstalment(sale)) }}</span>
                <span v-else>—</span>
              </td>
              <td class="sale-cell--status"><span :class="['reg-badge', 'reg-badge--' + sale.status]">{{ sale.status }}</span></td>
              <td class="sale-cell--actions">
                <div class="sales-row-actions">
                  <button type="button" class="reg-btn" :disabled="store.salesLoading" :data-testid="'asale-view-' + sale.id" @click="openDetail(sale.id)">Details</button>
                  <button v-if="canPay && sale.status === 'active'" type="button" class="reg-btn reg-btn--primary" :disabled="store.salesLoading" :data-testid="'asale-pay-' + sale.id" @click="openPay(sale)">Collect payment</button>
                </div>
              </td>
            </tr>
          </tbody>
        </table>
      </div>
      <div v-else-if="!store.salesError" class="reg-empty sales-empty" data-testid="asale-empty">
        <p class="reg-empty-title">{{ hasSaleFilters ? 'No matching records' : repayments ? 'No repayment plans found' : 'No appliance sales yet' }}</p>
        <p class="reg-empty-note">{{ hasSaleFilters ? 'Try a different search or clear the filters.' : repayments ? 'Create an instalment sale from Appliance sales.' : 'Add a catalogue item and unit before recording a sale.' }}</p>
        <button v-if="hasSaleFilters" type="button" class="reg-btn" data-testid="asale-clear-filters" @click="clearSaleFilters">Clear filters</button>
        <button v-else-if="canSell && !repayments" type="button" class="reg-btn reg-btn--primary" data-testid="asale-empty-sell" @click="openSell">Sell an appliance</button>
      </div>
    </div>

    <nav v-if="pageCount > 1" class="reg-pager" aria-label="Pages">
      <button type="button" class="reg-btn" data-testid="asale-previous" :disabled="store.salesLoading || page <= 1" @click="goTo(page - 1)">Previous</button>
      <span>Page {{ page }} of {{ pageCount }}</span>
      <button type="button" class="reg-btn" data-testid="asale-next-page" :disabled="store.salesLoading || page >= pageCount" @click="goTo(page + 1)">Next</button>
    </nav>

    <div v-if="mode === 'finance-exceptions'" class="reg-overlay" @click.self="close" @keydown.esc="close">
      <section v-dialog-focus tabindex="-1" class="reg-dialog" role="dialog" aria-modal="true" aria-labelledby="finance-title" data-testid="finance-exceptions">
        <h2 id="finance-title" class="reg-dialog-title">Finance exceptions</h2>
        <p v-if="financeMessage" role="status">{{ financeMessage }}</p>
        <p v-else-if="!financeRows.length" class="reg-help">No payment exceptions on this page.</p>
        <ul v-else class="recovery-worklist">
          <li v-for="item in financeRows" :key="item.reference">
            <strong>{{ nairaFromMinor(item.amount_minor) }}</strong>
            <p>{{ item.reference }}</p>
            <p>{{ item.review_reason === 'amount_or_currency_mismatch' ? 'Amount or currency mismatch' : item.review_reason === 'initialization_unconfirmed' || !item.review_reason ? 'Checkout setup unconfirmed' : 'Repayment needs review' }}</p>
            <button type="button" class="reg-btn" :data-testid="'finance-sale-' + item.reference" @click="openDetail(item.sale_id)">Open sale</button>
            <button type="button" class="reg-btn" :disabled="saving" :data-testid="'finance-verify-' + item.reference" @click="recheckFinance(item)">Verify with Paystack</button>
          </li>
        </ul>
        <div class="reg-dialog-actions">
          <button type="button" class="reg-btn" :disabled="saving || financeOffset === 0" data-testid="finance-previous" @click="loadFinance(financeOffset - 20)">Previous</button>
          <button type="button" class="reg-btn" :disabled="saving || financeOffset + 20 >= financeCount" data-testid="finance-next" @click="loadFinance(financeOffset + 20)">Next</button>
          <button type="button" class="reg-btn" data-testid="finance-close" @click="close">Close</button>
        </div>
      </section>
    </div>
    <div v-if="mode === 'recovery-worklist'" class="reg-overlay" @click.self="close" @keydown.esc="close">
      <section v-dialog-focus tabindex="-1" class="reg-dialog" role="dialog" aria-modal="true" aria-labelledby="recovery-worklist-title" data-testid="recovery-worklist">
        <header class="sale-detail-heading">
          <h2 id="recovery-worklist-title" class="reg-dialog-title">Recovery worklist</h2>
          <button type="button" class="reg-btn" data-testid="recovery-worklist-close" @click="close">Close</button>
        </header>
        <label class="reg-field">
          <span class="reg-label">Case status</span>
          <select v-model="recoveryFilter" class="reg-input" data-testid="recovery-worklist-filter" @change="loadRecoveryWorklist(1)">
            <option value="">Open cases</option>
            <option v-for="status in recoveryStatuses" :key="status" :value="status">{{ recoveryLabels[status] }}</option>
          </select>
        </label>
        <p v-if="recoveryListLoading" role="status">Loading recovery cases…</p>
        <div v-else-if="recoveryListError" role="alert">
          <p>{{ recoveryListError }}</p>
          <button type="button" class="reg-btn" data-testid="recovery-worklist-retry" @click="loadRecoveryWorklist(recoveryPage)">Try again</button>
        </div>
        <p v-else-if="!recoveryList.length" class="reg-help">No recovery cases match this status.</p>
        <ul v-else class="swap-receipt">
          <li v-for="item in recoveryList" :key="item.id">
            <strong>{{ item.pue_appliance_sales?.customers?.full_name ?? 'Customer unavailable' }}</strong>
            <p>{{ item.pue_appliance_sales?.pue_appliances?.serial_number ?? '—' }} · {{ recoveryLabels[item.status] }}</p>
            <p>{{ recoveryReason(item.reason) }}</p>
            <p v-if="item.promised_on || item.visit_on" class="reg-help">
              <span v-if="item.promised_on">Payment promised {{ formatPueDate(item.promised_on) }}. </span>
              <span v-if="item.visit_on">Visit scheduled {{ formatPueDate(item.visit_on) }}.</span>
            </p>
            <button type="button" class="reg-btn" :data-testid="'recovery-open-sale-' + item.id" @click="openDetail(item.sale_id, 'Recovery')">Open sale</button>
          </li>
        </ul>
        <nav v-if="recoveryTotal > recoveryPageSize" class="reg-pager" aria-label="Recovery pages">
          <button type="button" class="reg-btn" :disabled="recoveryListLoading || recoveryPage <= 1" data-testid="recovery-previous" @click="loadRecoveryWorklist(recoveryPage - 1)">Previous</button>
          <span>Page {{ recoveryPage }}</span>
          <button type="button" class="reg-btn" :disabled="recoveryListLoading || recoveryPage * recoveryPageSize >= recoveryTotal" data-testid="recovery-next" @click="loadRecoveryWorklist(recoveryPage + 1)">Next</button>
        </nav>
      </section>
    </div>

    <!-- Sell -->
    <div v-if="mode === 'sell'" class="reg-overlay" @click.self="close" @keydown.esc="close">
      <form v-dialog-focus tabindex="-1" class="reg-dialog" role="dialog" aria-modal="true" aria-labelledby="asale-title" data-testid="asale-sell-form" novalidate @submit.prevent="onSellFormSubmit">
        <h2 id="asale-title" class="reg-dialog-title">Sell an appliance</h2>

        <nav class="app-stepper" aria-label="Sale steps" data-testid="asale-stepper">
          <div class="app-step" :class="{ 'is-active': sellStep === 1, 'is-done': sellStep > 1 }" data-testid="asale-step-1">
            <span class="app-step-dot"><template v-if="sellStep > 1">&#10003;</template><template v-else>1</template></span>
            <span>Customer</span>
          </div>
          <div class="app-step-line" :class="{ 'is-done': sellStep > 1 }"></div>
          <div class="app-step" :class="{ 'is-active': sellStep === 2, 'is-done': sellStep > 2 }" data-testid="asale-step-2">
            <span class="app-step-dot"><template v-if="sellStep > 2">&#10003;</template><template v-else>2</template></span>
            <span>Appliance</span>
          </div>
          <div class="app-step-line" :class="{ 'is-done': sellStep > 2 }"></div>
          <div class="app-step" :class="{ 'is-active': sellStep === 3 }" data-testid="asale-step-3">
            <span class="app-step-dot">3</span>
            <span>{{ sell.saleType === 'instalment' ? 'Plan' : 'Confirm' }}</span>
          </div>
        </nav>

        <div v-if="sellStep === 1">
          <div class="reg-field">
            <label class="reg-label" for="asale-search">Customer <span class="reg-req" aria-hidden="true">*</span></label>
            <input id="asale-search" v-model="customerQuery" class="reg-input" type="search" autocomplete="off" placeholder="Name, phone, email or meter number" data-testid="asale-customer-search" @input="onCustomerSearch" />
            <p v-if="store.customersError" class="reg-help" role="alert">{{ store.customersError }}</p>
            <ul v-if="store.customers.length && !sell.customer" class="app-pick" data-testid="asale-customers">
              <li v-for="c in store.customers" :key="c.id">
                <button type="button" class="app-pick-item" :disabled="c.status !== 'active'" :data-testid="`asale-customer-${c.id}`" @click="pickCustomer(c)">
                  <strong>{{ c.full_name ?? 'Unnamed customer' }}</strong>
                  <span>{{ c.phone ?? 'No phone' }}{{ c.station_id ? ` · Station ${c.station_id}` : '' }}{{ c.status !== 'active' ? ` · ${c.status}` : '' }}</span>
                  <small>{{ c.meters.join(', ') }}</small>
                </button>
              </li>
            </ul>
            <p v-else-if="customerQuery.trim().length >= 2 && !store.customers.length && !sell.customer && !store.customersError" class="reg-help">No active customer with a matching account meter. Search by meter number or check Management → Accounts.</p>
            <p v-if="sell.customer" class="app-chosen" data-testid="asale-customer-chosen">
              <strong>{{ sell.customer.full_name }}</strong><br />{{ sell.customer.phone ?? 'No phone on account' }}<template v-if="sell.customer.email"> · {{ sell.customer.email }}</template><br />Station: {{ sell.customer.station_id ?? 'Not set on account' }}<br />{{ sell.customer.meters.length ? `Meter${sell.customer.meters.length > 1 ? 's' : ''}: ${sell.customer.meters.join(', ')}` : 'No meter under this customer account' }}
              <button type="button" class="swap-link" @click="clearCustomer">Change</button>
            </p>
            <div v-if="sell.customer" class="asale-risk" role="status" data-testid="asale-risk">
              <p v-if="riskError" class="reg-help">Risk check unavailable: {{ riskError }}</p>
              <p v-else-if="!risk" class="reg-help">Checking repayment and electricity history…</p>
              <template v-else>
                <span :class="['reg-badge', { 'reg-badge--lost': risk.level === 'high' }]">{{ riskLabels[risk.level] }}</span>
                <ul class="reg-help"><li v-for="reason in risk.reasons" :key="reason">{{ reason }}</li></ul>
              </template>
            </div>
          </div>
          <div v-if="sell.customer" class="reg-field">
            <label class="reg-label" for="asale-contact-phone">Appliance contact phone (optional)</label>
            <input id="asale-contact-phone" v-model.trim="sell.contactPhone" type="tel" autocomplete="tel" maxlength="40" class="reg-input" data-testid="asale-contact-phone" aria-describedby="asale-contact-help" />
            <p id="asale-contact-help" class="reg-help">Save a number for this sale linked to the selected customer and meter. Their sign-in phone stays separate.</p>
          </div>
          <div v-if="sell.customer" class="reg-field">
            <label class="reg-label" for="asale-meter">Account meter</label>
            <select id="asale-meter" v-model="sell.meterId" class="reg-input" required data-testid="asale-meter">
              <option value="">Select an account meter</option>
              <option v-for="m in sell.customer.meters" :key="m" :value="m">{{ m }}</option>
            </select>
          </div>

        </div>

        <div v-else-if="sellStep === 2">
          <SerialScanner testid="asale" @scan="onSerialScanned" />
          <p v-if="scanProblem" class="reg-help" role="alert" data-testid="asale-scan-problem">{{ scanProblem }}</p>
          <div class="reg-field">
            <label class="reg-label" for="asale-unit">Appliance unit <span class="reg-req" aria-hidden="true">*</span></label>
            <select id="asale-unit" v-model="sell.applianceId" class="reg-input" data-testid="asale-unit" @change="onUnitChosen">
              <option value="">Choose…</option>
              <option v-for="u in unitChoices" :key="u.id" :value="u.id">{{ u.label }}</option>
            </select>
            <p v-if="!unitChoices.length" class="reg-help" data-testid="asale-no-stock">No units are stocked at station {{ sell.customer?.station_id ?? 'for this customer' }}. Under Appliance units, set a unit's “Stocked at” station, or transfer one here under Stock → Operations.</p>
          </div>

          <div class="reg-field">
            <label class="reg-label" for="asale-type">Payment</label>
            <select id="asale-type" v-model="sell.saleType" class="reg-input" data-testid="asale-type">
              <option value="instalment">Instalment</option>
              <option value="full">Full payment</option>
            </select>
          </div>
          <div class="reg-field">
            <label class="reg-label" for="asale-total">{{ saleQuote.mode === 'exclusive' ? 'Price before VAT (₦)' : 'Price (₦)' }} <span class="reg-req" aria-hidden="true">*</span></label>
            <input id="asale-total" v-model="sell.total" class="reg-input" inputmode="decimal" autocomplete="off" data-testid="asale-total" />
            <p v-if="saleQuote.mode !== 'none' && saleQuote.totalMinor" class="reg-help" role="status" data-testid="asale-vat">Customer pays {{ nairaFromMinor(saleQuote.totalMinor) }}, including {{ nairaFromMinor(saleQuote.vatMinor) }} VAT at {{ formatVatRate(saleQuote.rate) }}.</p>
          </div>
          <label v-if="sell.saleType === 'full'" class="sales-overdue">
            <input v-model="sell.paidInFull" type="checkbox" data-testid="asale-deposit" />
            Full payment already received · {{ nairaFromMinor(saleQuote.totalMinor ?? 0) }}
          </label>
          <div v-else class="reg-field">
            <label class="reg-label" for="asale-deposit-amount">Deposit (₦) <span class="reg-req" aria-hidden="true">*</span></label>
            <input id="asale-deposit-amount" v-model="sell.deposit" class="reg-input" inputmode="decimal" autocomplete="off" aria-describedby="asale-deposit-help" data-testid="asale-deposit-amount" />
            <p id="asale-deposit-help" class="reg-help">The deposit counts as month 1 of the plan.</p>
          </div>
        </div>

        <div v-else>
          <div class="app-plan app-review" data-testid="asale-review-summary">
            <strong>{{ sell.customer?.full_name ?? 'Customer' }}</strong>
            <span>{{ selectedUnitLabel }} · {{ nairaFromMinor(saleQuote.totalMinor) }}{{ saleQuote.mode !== 'none' ? ` (VAT ${nairaFromMinor(saleQuote.vatMinor)})` : '' }}</span>
            <small>{{ sell.saleType === 'instalment' ? `Deposit (month 1): ${nairaFromMinor(minorFromNaira(sell.deposit) ?? 0)}` : `Paid now: ${nairaFromMinor(sell.paidInFull ? saleQuote.totalMinor ?? 0 : 0)}` }}{{ sell.meterId ? ` · Meter ${sell.meterId}` : '' }}{{ sell.customer?.station_id ? ` · Station ${sell.customer.station_id}` : '' }}</small>
          </div>
          <template v-if="sell.saleType === 'instalment'">
            <div class="reg-field"><label class="reg-label" for="asale-deposit-date">Deposit date</label><input id="asale-deposit-date" v-model="sell.depositOn" type="date" :max="todayLagos()" required class="reg-input" data-testid="asale-deposit-date" /><p class="reg-help">The first repayment is due one month after the deposit.</p></div>
            <div class="reg-field"><label class="reg-label" for="asale-term">Repayment months: {{ sell.termMonths - 1 }}</label><input id="asale-term" v-model.number="sell.termMonths" type="range" min="2" max="37" step="1" :aria-valuetext="`${sell.termMonths - 1} repayment months`" class="reg-input" data-testid="asale-term" /><p class="reg-help">1 to 36 repayments, plus the deposit month.</p></div>
            <div class="app-plan" data-testid="asale-plan-preview"><strong>{{ sell.termMonths }} months: deposit, then {{ sell.termMonths - 1 }} repayments</strong><span>{{ nairaFromMinor(planPreview.monthlyMinor) }} per month</span><small>Final month: {{ nairaFromMinor(planPreview.finalMinor) }} · Remaining after deposit: {{ nairaFromMinor(planPreview.remainingMinor) }}</small></div>
            <div class="reg-field"><label class="reg-label" for="asale-overdue-action">If a payment becomes overdue</label><select id="asale-overdue-action" v-model="sell.overdueAction" class="reg-input" data-testid="asale-overdue-action"><option value="manual">Manual review</option><option value="notify">Notify and open recovery review</option></select><p class="reg-help">Every overdue plan follows the steps under Sales → Collections. A disconnect is only requested after a super admin approves it.</p></div>
            <div class="reg-field"><label class="reg-label" for="asale-grace">Grace period (days)</label><input id="asale-grace" v-model.number="sell.graceDays" type="number" min="0" max="60" class="reg-input" data-testid="asale-grace" /></div>
          </template>
          <fieldset class="app-sale-terms">
            <legend class="reg-label">Sale and payment terms</legend>
            <p id="asale-terms-copy" class="reg-help">The total shown is the agreed price. Full payment settles the outstanding balance in one payment. For instalments, the deposit is paid on the selected date as month 1 and the remaining balance is due on the scheduled dates for the later months. Paying early does not change the agreed price.</p>
            <label class="sales-overdue"><input v-model="sell.handedOver" type="checkbox" data-testid="asale-handed-over" /> The customer is taking the appliance now</label>
            <p class="reg-help">Leave unticked if it will be delivered later. It then waits under Sales → Deployments.</p>
            <label class="sales-overdue"><input v-model="sell.termsAccepted" type="checkbox" required aria-describedby="asale-terms-copy" data-testid="asale-terms-accept" /> I confirm the customer agrees to the sale and payment terms shown.</label>
          </fieldset>
          <div v-if="sell.saleType === 'instalment' || sell.paidInFull" class="reg-field">
            <label class="reg-label" for="asale-method">Paid by</label>
            <select id="asale-method" v-model="sell.depositMethod" class="reg-input" data-testid="asale-method">
              <option v-for="[value, label] in METHODS" :key="value" :value="value">{{ label }}</option>
            </select>
          </div>          <template v-if="(sell.saleType === 'instalment' || sell.paidInFull) && sell.depositMethod !== 'cash'">
            <div class="reg-field">
              <label class="reg-label" for="asale-payment-reference">{{ sell.depositMethod === 'pos' ? 'POS slip number' : 'Transfer reference' }}</label>
              <input id="asale-payment-reference" v-model.trim="sell.depositReference" maxlength="80" class="reg-input" data-testid="asale-payment-reference" />
            </div>
            <div class="reg-field">
              <label class="reg-label" for="asale-payment-receipt">Receipt photo or PDF</label>
              <input id="asale-payment-receipt" :key="sell.depositMethod" type="file" accept="image/jpeg,image/png,image/webp,application/pdf" class="reg-input" data-testid="asale-payment-receipt" @change="sell.depositReceipt = $event.target.files?.[0] ?? null" />
              <p class="reg-help">Enter a payment reference or upload a receipt.</p>
            </div>
            <label class="sales-overdue"><input v-model="sell.depositReceived" type="checkbox" data-testid="asale-payment-received" /> I confirm this payment was received.</label>
          </template>
        </div>

        <ul v-if="problems.length" class="reg-problems" role="alert" data-testid="asale-problems"><li v-for="p in problems" :key="p">{{ p }}</li></ul>
        <div class="reg-dialog-actions">
          <button v-if="sellStep === 1" type="button" class="reg-btn" data-testid="asale-cancel" @click="close">Cancel</button>
          <button v-else type="button" class="reg-btn" :disabled="saving" data-testid="asale-back" @click="prevSellStep">Back</button>
          <button v-if="sellStep < 3" type="button" class="reg-btn reg-btn--primary" data-testid="asale-next" @click="nextSellStep">Next</button>
          <button v-else type="submit" class="reg-btn reg-btn--primary" :disabled="saving" data-testid="asale-save">{{ saving ? 'Saving…' : 'Record sale' }}</button>
        </div>
      </form>
    </div>

    <!-- Record payment -->
    <div v-if="mode === 'pay'" class="reg-overlay" @click.self="close" @keydown.esc="close">
      <form v-dialog-focus tabindex="-1" class="reg-dialog repayment-dialog" role="dialog" aria-modal="true" aria-labelledby="apay-title" data-testid="asale-pay-form" novalidate @submit.prevent="submitPay">
        <h2 id="apay-title" class="reg-dialog-title">Take a payment</h2>

        <!-- 1. What is being paid -->
        <template v-if="pay.scheduled">
          <div class="app-instalments" data-testid="apay-instalments">
            <div v-for="item in unpaidMonths" :key="item.id" class="app-month" :class="{ 'is-selected': pay.instalmentIds.includes(item.id) }">
              <label class="app-month-body">
                <span><input v-model="pay.instalmentIds" type="checkbox" :value="item.id" :disabled="saving || !!pay.checkout" :data-testid="`apay-month-${item.instalment_number}`" /> Month {{ item.instalment_number }}</span>
                <strong>{{ nairaFromMinor(item.amount_minor - item.paid_minor) }}</strong>
                <small>{{ formatDue(item) }}</small>
              </label>
            </div>
          </div>
          <details v-if="settledMonths.length" class="apay-settled" data-testid="apay-settled">
            <summary>Already paid ({{ settledMonths.length }})</summary>
            <div v-for="item in settledMonths" :key="item.id" :data-testid="`apay-month-detail-${item.instalment_number}`">
              <p>Month {{ item.instalment_number }} · {{ item.status === 'paid' ? 'Paid' : item.status }} · {{ nairaFromMinor(item.paid_minor) }}<template v-if="item.paid_at"> · {{ new Date(item.paid_at).toLocaleDateString('en-GB', { timeZone: 'Africa/Lagos' }) }}</template></p>
              <p v-for="payment in pay.payments.filter((entry) => entry.pue_appliance_payment_allocations?.some((allocation) => allocation.instalment_id === item.id))" :key="payment.id" class="reg-help">
                {{ payment.method }}<template v-if="payment.reference"> · {{ payment.reference }}</template>
                <a v-if="payment.receiptUrl" :href="payment.receiptUrl" target="_blank" rel="noopener noreferrer" :data-testid="`apay-view-receipt-${payment.id}`">View receipt</a>
                <span v-else-if="payment.receipt_path">Receipt unavailable. Reopen the payment to try again.</span>
              </p>
            </div>
          </details>
        </template>
        <p class="apay-total" aria-live="polite" data-testid="apay-total">Amount to pay: <strong>{{ nairaFromMinor(pay.scheduled ? selectedPaymentMinor : pay.balanceMinor) }}</strong></p>

        <!-- 2. How it is paid. Nothing else shows until one is chosen. -->
        <fieldset v-if="!pay.checkout" class="apay-methods">
          <legend class="reg-label">How is the customer paying?</legend>
          <label v-for="[value, label] in payMethods" :key="value" class="apay-method" :class="{ 'is-selected': pay.method === value }">
            <input type="radio" name="apay-method" :value="value" :checked="pay.method === value" :disabled="saving" :data-testid="`apay-method-${value}`" @change="chooseMethod(value)" /> {{ label }}
          </label>
        </fieldset>
        <p v-if="pay.manualEnabled === false" class="reg-help" data-testid="apay-manual-disabled">Cash, transfer and POS are turned off.</p>

        <!-- 3. Fields for the chosen method only -->
        <template v-if="isManual">
          <div v-if="pay.method !== 'cash'" class="reg-field">
            <label class="reg-label" for="apay-ref">{{ pay.method === 'pos' ? 'POS slip number' : 'Transfer reference' }}</label>
            <input id="apay-ref" v-model="pay.reference" class="reg-input" autocomplete="off" data-testid="apay-ref" />
            <p class="reg-help">Confirm the payment was received, then enter its reference or upload a receipt.</p>
          </div>
          <div class="reg-field"><label class="reg-label" for="apay-receipt">Receipt photo or PDF (optional)</label><input id="apay-receipt" :key="pay.method" type="file" accept="image/jpeg,image/png,image/webp,application/pdf" class="reg-input" data-testid="apay-receipt" @change="pay.receipt = $event.target.files?.[0] ?? null" /></div>
          <label v-if="pay.method !== 'cash'" class="sales-overdue"><input v-model="pay.received" type="checkbox" data-testid="apay-received" /> I confirm this payment was received.</label>
          <div class="reg-field"><label class="reg-label" for="apay-note">Note (optional)</label><input id="apay-note" v-model="pay.note" class="reg-input" maxlength="300" data-testid="apay-note" /></div>
        </template>
        <template v-else-if="pay.method === 'paystack' && !pay.checkout">
          <div class="reg-field">
            <label class="reg-label" for="apay-channel">Paystack option</label>
            <select id="apay-channel" v-model="pay.channel" class="reg-input" data-testid="apay-channel">
              <option value="">Online checkout (card, bank)</option>
              <option value="ussd">USSD code (GTBank 737)</option>
              <option value="bank_transfer">Transfer to a one-time account</option>
            </select>
          </div>
          <div v-if="!pay.accountEmail" class="reg-field">
            <label class="reg-label" for="apay-email">Customer email (optional)</label>
            <input id="apay-email" v-model.trim="pay.email" type="email" autocomplete="off" maxlength="254" class="reg-input" aria-describedby="apay-email-help" data-testid="apay-email" />
            <p id="apay-email-help" class="reg-help">{{ pay.phone ? `Left blank, the phone number ${pay.phone} is used.` : 'No phone number is on record, so enter an email.' }}</p>
          </div>
        </template>

        <section v-if="pay.checkout?.instructions" class="reg-field" aria-label="Payment instructions" data-testid="apay-assisted-instructions">
          <strong>{{ nairaFromMinor(pay.checkout.amountMinor) }}</strong>
          <span>Reference {{ pay.checkout.reference }}</span>
          <span v-if="pay.checkout.instructions.ussdCode">Dial {{ pay.checkout.instructions.ussdCode }}</span>
          <span v-if="pay.checkout.instructions.accountNumber">{{ pay.checkout.instructions.bankName }} · {{ pay.checkout.instructions.accountNumber }} · {{ pay.checkout.instructions.accountName }}</span>
          <span v-if="pay.checkout.instructions.expiresAt">Expires {{ new Date(pay.checkout.instructions.expiresAt).toLocaleString("en-NG", { timeZone: "Africa/Lagos" }) }} (WAT)</span>
          <p class="reg-help">{{ pay.checkout.instructions.message }} Use Check payment to confirm settlement.</p>
        </section>
        <ul v-if="problems.length" class="reg-problems" role="alert" data-testid="apay-problems"><li v-for="p in problems" :key="p">{{ p }}</li></ul>

        <div class="reg-dialog-actions repayment-actions">
          <button type="button" class="reg-btn" @click="close">Cancel</button>
          <button v-if="pay.method === 'paystack'" type="button" class="reg-btn" :disabled="saving" data-testid="apay-paystack-verify" @click="verifyPaystack">Check payment</button>
          <a v-if="pay.checkout?.authorizationUrl" class="reg-btn reg-btn--primary" :href="pay.checkout.authorizationUrl" target="_blank" rel="noopener noreferrer" data-testid="apay-paystack-open">Open Paystack checkout</a>
          <button v-if="pay.method === 'paystack' && !pay.checkout" type="button" class="reg-btn reg-btn--primary" :disabled="saving || !hasSelection" data-testid="apay-paystack" @click="startPaystack">{{ pay.channel ? 'Get payment instructions' : 'Start Paystack checkout' }}</button>
          <button v-if="isManual" type="submit" class="reg-btn reg-btn--primary" :disabled="saving || !!pay.checkout || !hasSelection" data-testid="apay-save">{{ saving ? 'Saving…' : 'Record payment' }}</button>
        </div>
      </form>
    </div>

    <!-- Details -->
    <div v-if="mode === 'detail'" class="reg-overlay sale-detail-overlay" @click.self="close" @keydown.esc="close">
      <div v-dialog-focus tabindex="-1" class="reg-dialog sale-detail-dialog" role="dialog" aria-modal="true" aria-labelledby="adet-title" data-testid="asale-detail">
        <header class="sale-detail-heading">
          <h2 id="adet-title" class="reg-dialog-title">Sale details</h2>
          <button type="button" class="reg-btn" data-testid="asale-detail-close" @click="close">Close</button>
        </header>
        <p v-if="detailError" class="reg-problems" role="alert">{{ detailError }}</p>
        <template v-else-if="detail">
          <p class="reg-help">{{ detail.customers?.full_name }} · {{ detail.pue_appliances?.pue_appliance_types?.name }} ({{ detail.pue_appliances?.serial_number }})</p>
          <nav class="sale-detail-sections" aria-label="Sale detail sections">
            <button v-for="section in ['Overview', 'Payments', 'Recovery']" :key="section" type="button" class="reg-btn" :class="{ 'reg-btn--primary': detailSection === section }" :aria-pressed="detailSection === section" :data-testid="'asale-section-' + section.toLowerCase()" @click="detailSection = section">{{ section }}</button>
          </nav>
          <section v-if="detail.status === 'completed'" class="sale-completed" data-testid="asale-completed">
            <strong>Paid in full</strong>
            <span>{{ nairaFromMinor(detail.paidMinor) }} received · {{ formatPueDate(detail.ended_at) }}</span>
          </section>
          <div v-show="detailSection === 'Overview'">
          <section class="app-customer-bio" data-testid="asale-customer-bio"><h3 class="live-sub">Customer account</h3><dl><div><dt>Name</dt><dd>{{ detail.customers?.full_name ?? '—' }}</dd></div><div><dt>Phone</dt><dd>{{ detail.customers?.phone || detail.contact_phone || '—' }}</dd></div><div><dt>Email</dt><dd data-testid="asale-email">{{ detail.customers?.email || detail.contact_email || '—' }}</dd></div><div><dt>Station ID</dt><dd>{{ detail.station_id ?? '—' }}</dd></div><div><dt>Meter</dt><dd>{{ detail.meter_id ?? '—' }}</dd></div><div><dt>All account meters</dt><dd>{{ detail.accountMeters?.join(', ') || '—' }}</dd></div><div><dt>Account status</dt><dd>{{ detail.customers?.status ?? '—' }}</dd></div></dl>
          <CallCustomer :key="detail.id" :name="detail.customers?.full_name ?? ''" :phones="[detail.contact_phone, detail.customers?.phone]" />
          <template v-if="canSell && !detail.customers?.email">
            <button v-if="!emailEdit.open" type="button" class="reg-btn" data-testid="asale-email-edit" @click="editEmail">{{ detail.contact_email ? 'Edit email' : 'Add email' }}</button>
            <div v-else class="reg-field">
              <label class="reg-label" for="asale-email-input">Contact email for this sale</label>
              <input id="asale-email-input" v-model.trim="emailEdit.value" type="email" autocomplete="off" maxlength="254" class="reg-input" data-testid="asale-email-input" />
              <p class="reg-help">Used for payments on this sale. The customer's sign-in email is not changed.</p>
              <div class="reg-dialog-actions">
                <button type="button" class="reg-btn" :disabled="saving" data-testid="asale-email-cancel" @click="emailEdit.open = false">Cancel</button>
                <button type="button" class="reg-btn reg-btn--primary" :disabled="saving" data-testid="asale-email-save" @click="saveEmail">Save email</button>
              </div>
            </div>
          </template>
          </section>
          <dl class="live-metrics">
            <div><dt>Price</dt><dd>{{ nairaFromMinor(detail.total_minor) }}</dd></div>
            <div v-if="detail.vat_minor > 0" data-testid="asale-detail-vat"><dt>VAT included ({{ formatVatRate(detail.vat_rate_basis_points) }})</dt><dd>{{ nairaFromMinor(detail.vat_minor) }}</dd></div>
            <div><dt>Paid</dt><dd>{{ nairaFromMinor(detail.paidMinor) }}</dd></div>
            <div><dt>Balance</dt><dd>{{ nairaFromMinor(detail.balanceMinor) }}</dd></div>
            <div><dt>Status</dt><dd>{{ detail.status }}</dd></div>
          </dl>
          <p class="reg-help" data-testid="asale-deployment">{{ detail.deployment_status === 'deployed' ? `Received by ${detail.received_by} on ${formatPueDate(detail.deployed_on)}` : detail.deployment_status === 'unrecorded' ? 'Delivery was not recorded for this sale.' : 'Customer has not received the appliance yet.' }} <RouterLink :to="{ name: 'appliance-deployments' }">Deployments</RouterLink></p>
          <p class="reg-help" data-testid="asale-terms-status">{{ detail.terms_accepted_at ? 'Terms accepted ' + formatPueDate(detail.terms_accepted_at) + ' · ' + detail.terms_version : 'Terms acceptance was not recorded for this sale.' }}</p>
          </div>
          <div v-show="detailSection === 'Payments'">
          <h3 class="live-sub">Payments</h3>
          <button v-if="canPay && detail.status === 'active'" class="reg-btn reg-btn--primary" type="button" data-testid="repayment-collect-from-plan" @click="openPay(detail)">Collect payment</button>
          <p v-if="detail.contact_phone" class="reg-help" data-testid="asale-saved-contact">Appliance contact: <a :href="`tel:${detail.contact_phone}`">{{ detail.contact_phone }}</a></p>
          <button v-if="canSell && detail.contact_phone" type="button" class="reg-btn" :disabled="saving" data-testid="asale-sync-phone" @click="syncSalePhone">Sync phone to CRM</button>
          <ul v-if="detail.payments.length" class="swap-receipt" data-testid="asale-payments">
            <li v-for="p in detail.payments" :key="p.id">
              {{ nairaFromMinor(p.amount_minor) }} by {{ p.method }}{{ p.reference ? ` (${p.reference})` : '' }} · {{ formatPueDate(p.paid_on || p.created_at) }}
              <template v-if="p.reference === 'deposit' && p.note"> · {{ p.note }}</template>
              <a v-if="p.receiptUrl" :href="p.receiptUrl" target="_blank" rel="noopener noreferrer" :data-testid="`asale-view-receipt-${p.id}`">View receipt</a>
              <span v-else-if="p.receipt_path">Receipt unavailable. Reopen the sale to try again.</span>
            </li>
          </ul>
          <p v-else class="reg-help">No payments recorded yet.</p>

          <template v-if="detail.sale_type === 'instalment'">
            <details v-if="isSuperAdmin && detail.status === 'active' && !detail.term_months" data-testid="legacy-plan">
              <summary>Reconcile legacy schedule</summary>
              <div class="reg-field">
                <label for="legacy-evidence" class="reg-label">Agreement or approval reference</label>
                <input id="legacy-evidence" v-model.trim="legacyEvidence" class="reg-input" maxlength="500" data-testid="legacy-evidence" />
                <label for="legacy-term" class="reg-label">Original plan term</label>
                <select id="legacy-term" v-model="legacyTerm" class="reg-input" data-testid="legacy-term">
                  <option :value="null" disabled>Select the documented term</option>
                  <option v-for="term in [13, 18, 24]" :key="term" :value="term">{{ term }} months</option>
                </select>
                <label for="legacy-months" class="reg-label">Remaining schedule</label>
                <textarea id="legacy-months" v-model="legacyMonths" class="reg-input" rows="5" aria-describedby="legacy-help" data-testid="legacy-months"></textarea>
                <p id="legacy-help" class="reg-help">Paste one row per month as YYYY-MM-DD, amount in naira. The documented amounts must total {{ nairaFromMinor(detail.balanceMinor) }}. Existing payments stay in the sale history.</p>
                <button type="button" class="reg-btn" :disabled="saving || !legacyEvidence || !legacyTerm || !legacyMonths.trim()" data-testid="legacy-save" @click="reconcileLegacy">Save schedule</button>
              </div>
            </details>
            <h3 class="live-sub">Repayment schedule</h3>
            <p v-if="detail.term_months" class="reg-help">{{ detail.term_months }} months · {{ nairaFromMinor(detail.deposit_minor) }} deposit · {{ sortedInstalments(detail).filter((item) => item.status === 'paid').length }} months paid<span v-if="detail.status === 'active'"> · {{ nairaFromMinor(overdueBalance(detail)) }} overdue</span></p>
            <div class="app-schedule" data-testid="asale-schedule"><div v-for="item in sortedInstalments(detail)" :key="item.id" :class="['app-schedule-row', item.status, { overdue: isOverdue(item) }]"><span>Month {{ item.instalment_number }}<template v-if="isDepositMonth(detail, item)"> · Deposit</template></span><span>{{ formatPueDate(item.due_on) }}</span><strong>{{ nairaFromMinor(item.amount_minor) }}</strong><span>{{ item.status === 'paid' ? 'Paid' : isOverdue(item) ? 'Overdue' : 'Upcoming' }}</span></div></div>
          </template>

          </div>
          <div v-show="detailSection === 'Recovery'">
          <h3 class="live-sub">Recovery history</h3>
          <ul v-if="detail.pue_appliance_sale_events?.length" class="swap-receipt" data-testid="sale-event-history">
            <li v-for="event in saleEvents" :key="event.id">
              {{ saleEventLabels[event.kind] }} · {{ formatPueDate(event.created_at) }}<template v-if="event.reason"> · {{ event.reason }}</template>
              <small> · {{ event.notified_at ? 'Customer inbox updated' : 'Customer notice pending' }}</small>
            </li>
          </ul>
          <div v-if="canRecover && detail.status === 'cancelled'" class="swap-cancel">
            <h3 class="live-sub">Resume collections</h3>
            <p class="reg-help">Recorded payments and original due dates carry forward. Overdue months remain overdue. The same appliance and account meter must still be available.</p>
            <label class="reg-label" for="resume-reason">Reason for resuming</label>
            <input id="resume-reason" v-model.trim="resumeReason" class="reg-input" maxlength="200" data-testid="resume-reason" />
            <button type="button" class="reg-btn reg-btn--primary" :disabled="saving || resumeReason.length < 3" data-testid="resume-sale" @click="submitResume">Resume payments</button>
          </div>
          <ul v-if="detail.pue_appliance_recovery_cases?.length" class="swap-receipt">
            <li v-for="item in detail.pue_appliance_recovery_cases" :key="item.id">
              <strong>{{ recoveryLabels[item.status] }}</strong> · {{ item.case_type }}
              <p>{{ recoveryReason(item.reason) }}</p>
              <p v-if="item.promised_on">Payment promised {{ formatPueDate(item.promised_on) }}</p>
              <p v-if="item.visit_on">Visit scheduled {{ formatPueDate(item.visit_on) }}</p>
              <p v-if="item.resolution">{{ item.resolution }}</p>
              <button v-if="canRecover && !['resolved', 'cancelled'].includes(item.status)" type="button" class="reg-btn" :data-testid="'recovery-edit-' + item.id" @click="editRecovery(item)">Update case</button>
            </li>
          </ul>
          <p v-else class="reg-help">No recovery cases recorded.</p>
          <ul v-if="detail.pue_appliance_meter_actions?.length" class="swap-receipt"><li v-for="item in detail.pue_appliance_meter_actions" :key="item.id">{{ item.action }} · {{ item.status }} — {{ item.reason }}</li></ul>
          <div v-if="recoveryDraft.id" class="swap-cancel">
            <h3 class="live-sub">Update recovery case</h3>
            <label class="reg-field"><span class="reg-label">Status</span>
              <select v-model="recoveryDraft.status" class="reg-input" data-testid="recovery-edit-status">
                <option v-for="status in recoveryStatuses" :key="status" :value="status">{{ recoveryLabels[status] }}</option>
              </select>
            </label>
            <label class="reg-field"><span class="reg-label">Promised payment date</span><input v-model="recoveryDraft.promisedOn" type="date" class="reg-input" data-testid="recovery-promised-on" /></label>
            <label class="reg-field"><span class="reg-label">Visit date</span><input v-model="recoveryDraft.visitOn" type="date" class="reg-input" data-testid="recovery-visit-on" /></label>
            <label class="reg-field"><span class="reg-label">Outcome notes</span><textarea v-model.trim="recoveryDraft.resolution" class="reg-input" maxlength="500" data-testid="recovery-resolution" /></label>
            <div class="reg-dialog-actions">
              <button type="button" class="reg-btn" :disabled="saving" data-testid="recovery-edit-cancel" @click="recoveryDraft.id = ''">Cancel</button>
              <button type="button" class="reg-btn reg-btn--primary" :disabled="saving" data-testid="recovery-edit-save" @click="saveRecovery">Save case</button>
            </div>
          </div>
          <div v-if="canRecover && detail.status === 'active'" class="swap-cancel">
            <h3 class="live-sub">Overdue and recovery</h3>
            <select v-model="recovery.caseType" class="reg-input" data-testid="recovery-type"><option value="overdue">Overdue follow-up</option><option value="cancellation">Cancellation review</option><option value="repossession">Repossession case</option></select>
            <input v-model="recovery.reason" class="reg-input" placeholder="Reason and customer contact notes" data-testid="recovery-reason" />
            <div class="reg-dialog-actions"><button type="button" class="reg-btn" data-testid="recovery-open" @click="openRecovery">Open recovery case</button></div>
          </div>

          <div v-if="isSuperAdmin && detail.status === 'active' && detail.meter_id" class="swap-cancel">
            <h3 class="live-sub">Meter control</h3><p class="reg-help">The request stays pending until a configured meter provider confirms the physical relay state.</p>
            <select v-model="meterAction.action" class="reg-input" data-testid="meter-action"><option value="disconnect">Request disconnect</option><option value="reconnect">Request reconnect</option></select>
            <input v-model="meterAction.reason" class="reg-input" placeholder="Reason" data-testid="meter-action-reason" />
            <button type="button" class="reg-btn" data-testid="meter-action-save" @click="submitMeterAction">Create provider request</button>
          </div>

          <div v-if="canRecover && detail.status === 'active'" class="swap-cancel">
            <SerialScanner testid="aend" label="Scan returned unit" @scan="checkReturned" />
            <p v-if="returnCheck" class="reg-help" role="status" data-testid="aend-scan-result">{{ returnCheck }}</p>
            <label class="reg-label" for="aend-outcome">End this sale</label>
            <select id="aend-outcome" v-model="end.outcome" class="reg-input" data-testid="aend-outcome">
              <option value="repossessed">Repossessed (unit waits for inspection)</option>
              <option value="cancelled">Cancelled (unit returns to stock)</option>
            </select>
            <input v-model="end.reason" class="reg-input" style="margin-top: 8px" placeholder="Reason" autocomplete="off" data-testid="aend-reason" />
            <p class="reg-help">Money already received stays on record.</p>
              <button type="button" class="reg-btn" style="margin-top: 8px" :disabled="saving" data-testid="aend-save" @click="submitEnd">End sale</button>
          </div>
          </div>
          <ul v-if="problems.length" class="reg-problems" role="alert"><li v-for="p in problems" :key="p">{{ p }}</li></ul>
        </template>
      </div>
    </div>
  </section>
</template>

<script setup>
import { initials } from "../services/initials.js";
/** Appliance sales: who bought which unit, what they have paid, what they owe. Server data only. */
import { computed, onBeforeUnmount, onMounted, reactive, ref, watch } from "vue";
import { useRoute } from "vue-router";
import { usePueAppliancesStore } from "../stores/pue-appliances-store.js";
import { usePueRegistryStore } from "../stores/pue-registry-store.js";
import { useBatterySwapAuthStore } from "../stores/auth";
import { vDialogFocus } from "../services/dialog-focus.js";
import SerialScanner from "./SerialScanner.vue";
import CallCustomer from "./CallCustomer.vue";
import { formatPueDate, minorFromNaira, nairaFromMinor, pueApi } from "../services/pue-api.js";
import { recordLabel } from "../services/registry-config.js";
import { formatVatRate, quoteVat } from "../lib/pue-vat.js";

const store = usePueAppliancesStore();
const props = defineProps({ repayments: Boolean });
const route = useRoute();
const accountSearch = ref("");
let accountSearchTimer;
const registry = usePueRegistryStore();
const auth = useBatterySwapAuthStore();
const canSell = computed(() => auth.can("pue.sales.create"));
const canPay = computed(() => auth.can("pue.payments.record"));
const canRecover = computed(() => auth.can("pue.recovery.manage"));
const canReviewFinance = computed(() => auth.can("pue.finance.review"));
const isSuperAdmin = computed(() => auth.user?.role === "super-admin");
const METHODS = [["cash", "Cash"], ["transfer", "Bank transfer"], ["pos", "POS"]];

const statusFilter = ref("");
const typeFilter = ref("");
const overdueOnly = ref(false);
const page = ref(1);
const pageCount = computed(() => Math.max(1, Math.ceil(store.sales.total / 25)));
const mode = ref(null);
const sellStep = ref(1);
const saving = ref(false);
const problems = ref([]);
const toast = ref("");
const customerQuery = ref("");
const detail = ref(null);
const detailError = ref("");
const sell = reactive({ handedOver: false, termsAccepted: false, customer: null, meterId: "", contactPhone: "", applianceId: "", saleType: "instalment", total: "", deposit: "", paidInFull: false, depositMethod: "cash", depositReference: "", depositReceipt: null, depositReceived: false, termMonths: 19, depositOn: "", overdueAction: "manual", graceDays: 5 });
const pay = reactive({ id: "", balanceMinor: 0, instalments: [], instalmentIds: [], method: "cash", channel: "", reference: "", receipt: null, received: false, note: "", key: "", checkout: null });
const end = reactive({ id: "", outcome: "repossessed", reason: "" });
const recovery = reactive({ caseType: "overdue", reason: "" });
const meterAction = reactive({ action: "disconnect", reason: "" });
let toastTimer = null;
let searchTimer = null;

const sameStation = (a, b) => Boolean(a && b) && a.trim().toUpperCase() === b.trim().toUpperCase();
const unitChoices = computed(() =>
  (registry.options["appliance-units"] ?? []).filter((u) => u.status === "in_stock" && sameStation(u.station_id, sell.customer?.station_id)).map((u) => ({ id: u.id, label: recordLabel("appliance-units", u) }))
);
const selectedUnitLabel = computed(() => unitChoices.value.find((u) => u.id === sell.applianceId)?.label ?? "Appliance unit");
const vatSettings = ref(null);
const selectedType = computed(() => {
  const unit = (registry.options["appliance-units"] ?? []).find((u) => u.id === sell.applianceId);
  return (registry.options["appliance-types"] ?? []).find((t) => t.id === unit?.type_id);
});
/** The typed price turned into what the customer pays. */
const saleQuote = computed(() => quoteVat(minorFromNaira(sell.total), selectedType.value?.vat_mode, vatSettings.value));
const planPreview = computed(() => {
  const total = saleQuote.value.totalMinor ?? 0;
  const remaining = Math.max(0, total - (minorFromNaira(sell.deposit) ?? 0));
  const months = sell.termMonths - 1; // month 1 is the deposit
  const monthly = Math.floor(remaining / months);
  return { remainingMinor: remaining, monthlyMinor: monthly, finalMinor: remaining - monthly * (months - 1) };
});
const depositProblem = () => {
  if (sell.saleType !== "instalment") return "";
  const deposit = minorFromNaira(sell.deposit);
  return deposit > 0 && deposit < (saleQuote.value.totalMinor ?? 0) ? "" : "Enter a deposit above zero and below the price.";
};
const recoveryReason = (reason) => (reason?.startsWith("instalment:") ? "Repayment month overdue (opened automatically)." : reason);
/** Plans made before the deposit became month 1 have a month 1 that is a normal repayment. */
const isDepositMonth = (sale, item) => item.instalment_number === 1 && sale.pue_appliance_instalments.length === sale.term_months
  && sale.payments?.some((payment) => payment.reference === "deposit" && payment.pue_appliance_payment_allocations?.some((row) => row.instalment_id === item.id));
const todayLagos = () => new Intl.DateTimeFormat("sv-SE", { timeZone: "Africa/Lagos" }).format(new Date());
const selectedPaymentMinor = computed(() => pay.instalments.filter((item) => pay.instalmentIds.includes(item.id)).reduce((sum, item) => sum + Number(item.amount_minor) - Number(item.paid_minor), 0));

const reload = () => store.loadSales({ page: page.value, status: overdueOnly.value ? "" : statusFilter.value, typeId: typeFilter.value, overdue: overdueOnly.value, scheduled: props.repayments, q: accountSearch.value.trim() });
const sortedInstalments = (sale) => [...(sale.pue_appliance_instalments ?? [])].sort((a, b) => a.instalment_number - b.instalment_number);
const nextInstalment = (sale) => sortedInstalments(sale).find((item) => item.status === "scheduled");
const isOverdue = (item) => item?.status === "scheduled" && item.due_on < new Intl.DateTimeFormat("sv-SE", { timeZone: "Africa/Lagos" }).format(new Date());
const overdueBalance = (sale) => sortedInstalments(sale).filter(isOverdue).reduce((sum, month) => sum + month.amount_minor - month.paid_minor, 0);
const formatDue = (item) => `${isOverdue(item) ? "Overdue" : "Due"} ${new Date(`${item.due_on}T00:00:00`).toLocaleDateString("en-GB")}`;
function goTo(next) { page.value = next; reload(); }
function flash(message) {
  toast.value = message;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { toast.value = ""; }, 4000);
}
function close() { mode.value = null; }

async function openSell() {
  sellStep.value = 1;
  sell.contactPhone = "";
  Object.assign(sell, { handedOver: false, termsAccepted: false, contactPhone: "", customer: null, meterId: "", applianceId: "", saleType: "instalment", total: "", deposit: "", paidInFull: false, depositMethod: "cash", depositReference: "", depositReceipt: null, depositReceived: false, termMonths: 19, depositOn: todayLagos(), overdueAction: "manual", graceDays: 5 });
  customerQuery.value = "";
  store.customers = [];
  problems.value = [];
  mode.value = "sell";
  vatSettings.value = null;
  const [, , vat] = await Promise.all([registry.loadOptions("appliance-units"), registry.loadOptions("appliance-types"), pueApi.getVatSettings().catch((failure) => { problems.value = [failure.message]; return null; })]);
  vatSettings.value = vat;
}
function validateSellStep(step) {
  problems.value = [];
  if (step === 1) {
    if (!sell.customer || !sell.meterId) problems.value.push("Choose a Beverly customer and an account meter.");
    return problems.value.length === 0;
  }
  const total = saleQuote.value.totalMinor;
  if (step === 2) {
    if (!sell.applianceId) problems.value.push("Choose an appliance unit.");
    if (total === null || total <= 0) problems.value.push("Enter the price in naira.");
    else if (depositProblem()) problems.value.push(depositProblem());
    return problems.value.length === 0;
  }
  return true;
}
function nextSellStep() {
  if (!validateSellStep(sellStep.value)) return;
  sellStep.value = Math.min(3, sellStep.value + 1);
}
function prevSellStep() {
  sell.termsAccepted = false;
  problems.value = [];
  sellStep.value = Math.max(1, sellStep.value - 1);
}
function onSellFormSubmit() {
  if (sellStep.value < 3) {
    nextSellStep();
    return;
  }
  void submitSell();
}
function onCustomerSearch() {
  clearTimeout(searchTimer);
  searchTimer = setTimeout(() => store.searchCustomers(customerQuery.value), 300);
}
const risk = ref(null);
const riskError = ref("");
const riskLabels = { low: "Low risk", medium: "Medium risk", high: "High risk", unknown: "Not enough history" };
const scanProblem = ref("");
const returnCheck = ref("");
let riskRequest = 0;
// Advice for the attendant; it never blocks the sale. A late answer for another customer or meter is dropped.
watch(() => [sell.customer?.id, sell.meterId], async ([customerId, meterId]) => {
  const current = ++riskRequest;
  risk.value = null;
  riskError.value = "";
  if (!customerId) return;
  try {
    const params = new URLSearchParams({ customerId, ...(meterId ? { meterId } : {}) });
    const answer = (await pueApi.opsGet(`/appliance-customer-risk?${params}`)).risk;
    if (current === riskRequest) risk.value = answer;
  } catch (failure) {
    if (current === riskRequest) riskError.value = failure.message;
  }
});
function onSerialScanned(code) {
  const match = (registry.options["appliance-units"] ?? []).find((u) => u.serial_number.toUpperCase() === code.toUpperCase());
  scanProblem.value = "";
  if (match && unitChoices.value.some((u) => u.id === match.id)) { sell.applianceId = match.id; onUnitChosen(); return; }
  scanProblem.value = match ? `Unit ${code} is not in stock at this customer's station.` : `No unit has serial ${code}.`;
}
function checkReturned(code) {
  const expected = detail.value?.pue_appliances?.serial_number;
  returnCheck.value = expected && expected.toUpperCase() === code.toUpperCase()
    ? `Serial ${code} matches this sale.`
    : `Serial ${code} does not match this sale's unit (${expected ?? "unknown"}).`;
}
function pickCustomer(customer) {
  sell.customer = customer;
  sell.applianceId = "";
  sell.contactPhone = "";
  sell.meterId = customer.meters.length === 1 ? customer.meters[0] : "";
}
function clearCustomer() { sell.customer = null; sell.meterId = ""; sell.contactPhone = ""; }
/** Pre-fills the standard price of the chosen unit's type; the attendant can still change it. */
function onUnitChosen() {
  const unit = (registry.options["appliance-units"] ?? []).find((u) => u.id === sell.applianceId);
  const type = (registry.options["appliance-types"] ?? []).find((t) => t.id === unit?.type_id);
  if (type?.default_price_minor != null && !sell.total) sell.total = String(Number(type.default_price_minor) / 100);
}

async function submitSell() {
  if (saving.value) return;
  problems.value = [];
  const total = saleQuote.value.totalMinor;
  const deposit = sell.saleType === "instalment" ? minorFromNaira(sell.deposit) : (sell.paidInFull ? total ?? 0 : 0);
  if (!sell.customer || !sell.meterId) problems.value.push("Choose a Beverly customer and an account meter.");
  if (!sell.termsAccepted) problems.value.push("Confirm the customer agrees to the sale and payment terms.");
  if (!sell.applianceId) problems.value.push("Choose an appliance unit.");
  if (total === null || total <= 0) problems.value.push("Enter the price in naira.");
  if (depositProblem()) problems.value.push(depositProblem());
  if (sell.saleType === "instalment" && (!sell.depositOn || sell.depositOn > todayLagos())) problems.value.push("Choose a deposit date that is not in the future.");
  if (sell.overdueAction === "disconnect" && !sell.meterId) problems.value.push("Link a customer meter before choosing automated disconnect requests.");
  if (problems.value.length) return;
  saving.value = true;
  try {
    const sale = await store.sell({
      applianceId: sell.applianceId, customerId: sell.customer.id, meterId: sell.meterId, saleType: sell.saleType, termsVersion: "pue-sale-v2",
      contactPhone: sell.contactPhone || null,
      totalMinor: total, depositMinor: deposit, depositMethod: sell.depositMethod,
      depositReceived: needsEvidence && sell.depositReceived, depositReference: needsEvidence ? sell.depositReference || null : null, depositReceiptPath,
      ...(saleQuote.value.mode === "exclusive" ? { priceBeforeVatMinor: minorFromNaira(sell.total) } : {}),
      termMonths: sell.saleType === "instalment" ? sell.termMonths : null, depositOn: sell.saleType === "instalment" ? sell.depositOn : null,
      overdueAction: sell.overdueAction, graceDays: sell.graceDays
    });
    // The sale stands even if recording the handover fails; it then shows under Deployments.
    let handoverProblem = "";
    if (sell.handedOver) {
      const serialNumber = (registry.options["appliance-units"] ?? []).find((u) => u.id === sell.applianceId)?.serial_number;
      try {
        await pueApi.opsPost(`/deployments/${sale.id}`, { action: "deploy", date: new Intl.DateTimeFormat("sv-SE", { timeZone: "Africa/Lagos" }).format(new Date()), receivedBy: sell.customer.full_name || "Customer", serialNumber });
      } catch (failure) { handoverProblem = failure.message; }
    }
    mode.value = null;
    flash(handoverProblem ? `Sale recorded, but the handover was not saved: ${handoverProblem}` : sale.phoneSync === "not_synced" ? "Sale recorded. CRM phone sync needs review in Sale details."
      : sale.status === "completed" ? "Appliance paid in full. Sale completed." : "Sale recorded.");
    await openDetail(sale.id);
    await Promise.all([reload(), registry.loadOptions("appliance-units")]);
  } catch (failure) {
    problems.value = [failure.message];
  } finally { saving.value = false; }
}

const unpaidMonths = computed(() => (pay.instalments ?? []).filter((item) => item.status === "scheduled"));
const settledMonths = computed(() => (pay.instalments ?? []).filter((item) => item.status !== "scheduled"));
const payMethods = computed(() => [...(pay.manualEnabled === true ? METHODS : []), ["paystack", "Paystack"]]);
const isManual = computed(() => pay.manualEnabled === true && METHODS.some(([value]) => value === pay.method));
const hasSelection = computed(() => (pay.scheduled ? pay.instalmentIds.length > 0 : pay.balanceMinor > 0));
/** Clears the other method's entries, so a hidden field is never saved. */
function chooseMethod(method) {
  Object.assign(pay, { method, reference: "", receipt: null, received: false, note: "", channel: "" });
  problems.value = [];
}
async function openPay(sale) {
  // One key per dialog: a retry after a dropped connection can never record the money twice.
  let full;
  try { full = await store.getSale(sale.id); }
  catch (failure) { flash(failure.message); return; }
  Object.assign(pay, { id: sale.id, balanceMinor: full.balanceMinor, instalments: sortedInstalments(full), payments: full.payments ?? [], instalmentIds: [], method: "", channel: "", reference: "", receipt: null, received: false, note: "", key: crypto.randomUUID(), checkout: null, email: full.contact_email ?? "", accountEmail: full.customers?.email ?? "", phone: full.customers?.phone || full.contact_phone || "" });
  problems.value = [];
  mode.value = "pay";
  Object.assign(pay, { scheduled: Boolean(full.term_months), manualEnabled: null });
  // The next month due is the usual payment, so it starts ticked.
  const next = unpaidMonths.value[0];
  if (pay.scheduled && next) pay.instalmentIds = [next.id];
  try { pay.manualEnabled = (await pueApi.getAppliancePaymentSettings()).manualPaymentsEnabled; }
  catch (failure) { problems.value = [failure.message]; }
  if (pay.manualEnabled === false) pay.method = "paystack";
}
async function submitPay() {
  if (saving.value || pay.checkout || !isManual.value) return;
  problems.value = [];
  const amountMinor = pay.balanceMinor;
  if (pay.method !== "cash" && !pay.received) problems.value.push("Confirm that the payment was received.");
  if (pay.method !== "cash" && !pay.reference.trim() && !pay.receipt) problems.value.push("Enter a payment reference or upload a receipt.");
  if (pay.scheduled && !pay.instalmentIds.length) problems.value.push("Select at least one repayment month.");
  if (!pay.scheduled && amountMinor <= 0) problems.value.push("Nothing is outstanding on this sale.");
  if (problems.value.length) return;
  saving.value = true;
  try {
    const receiptPath = pay.receipt ? await store.createReceiptUpload(pay.id, pay.receipt) : null;
    const evidence = { method: pay.method, received: pay.received, reference: pay.reference.trim() || null, receiptPath, note: pay.note.trim() || null };
    let sale;
    if (pay.scheduled) {
      sale = await store.recordScheduledPayment(pay.id, { instalmentIds: pay.instalmentIds, ...evidence }, pay.key);
    } else {
      sale = await store.recordPayment(pay.id, { amountMinor, ...evidence }, pay.key);
    }
    mode.value = null;
    flash(sale?.status === "completed" ? "Appliance paid in full. Sale completed." : "Payment recorded.");
    if (sale?.status === "completed") await openDetail(pay.id);
    await reload();
  } catch (failure) {
    // An open checkout is resolved from the Paystack option.
    if (failure.code === "checkout_pending") chooseMethod("paystack");
    problems.value = [failure.message];
  } finally { saving.value = false; }
}
async function startPaystack() {
  problems.value = [];
  if (!hasSelection.value) {
    problems.value = [pay.scheduled ? "Select at least one repayment month." : "Nothing is outstanding on this sale."]; return;
  }
  if (!pay.accountEmail && pay.email && !EMAIL_PATTERN.test(pay.email)) { problems.value = ["Enter a valid email address."]; return; }
  saving.value = true;
  try { pay.checkout = await store.startPaystack(pay.id, pay.instalmentIds, pay.channel || undefined, pay.accountEmail ? undefined : pay.email || undefined); }
  catch (failure) { problems.value = [failure.message]; } finally { saving.value = false; }
}
async function verifyPaystack() {
  saving.value = true;
  try {
    const outcome = await store.verifyPaystack(pay.id);
    const confirmed = outcome.results?.some((item) => item.status === "fulfilled" || item.status === "already_fulfilled")
      || (pay.checkout && outcome.sale?.payments?.some((item) => item.method === "paystack" && item.reference === pay.checkout.reference));
    if (confirmed) {
      pay.checkout = null;
      pay.instalmentIds = [];
      pay.instalments = sortedInstalments(outcome.sale);
      pay.payments = outcome.sale.payments;
      problems.value = [];
      flash(outcome.sale.status === "completed" ? "Appliance paid in full. Sale completed." : "Paystack payment confirmed.");
      if (outcome.sale.status === "completed") await openDetail(pay.id);
      await reload();
    } else if (pay.checkout && outcome.results?.some((item) => item.reference === pay.checkout.reference && item.status === "failed")) {
      pay.checkout = null;
      problems.value = ["Paystack closed this checkout without settling the payment. You can start another checkout."];
    } else {
      const pending = outcome.results?.find((item) => item.status === "ignored" || item.status === "blocked");
      if (pending?.instructions) {
        pay.checkout = pending;
        pay.instalmentIds = pending.instalmentIds;
        problems.value = ["Paystack is still waiting for confirmation."];
      } else if (pending?.authorizationUrl && /^https:\/\/checkout\.paystack\.com\//.test(pending.authorizationUrl)) {
        pay.checkout = pending;
        pay.instalmentIds = pending.instalmentIds;
        problems.value = ["Paystack has not confirmed this payment. You can reopen the existing checkout."];
      } else if (pending) {
        problems.value = [`Payment needs review. Give finance reference ${pending.reference} before collecting again.`];
      } else {
        problems.value = ["No pending Paystack checkout was found for this plan."];
      }
    }
  }
  catch (failure) { problems.value = [failure.message]; } finally { saving.value = false; }
}

const EMAIL_PATTERN = /^[^@\s]+@[^@\s]+\.[^@\s]+$/;
const emailEdit = reactive({ open: false, value: "" });
function editEmail() { problems.value = []; Object.assign(emailEdit, { open: true, value: detail.value.contact_email ?? "" }); }
async function saveEmail() {
  problems.value = [];
  if (emailEdit.value && !EMAIL_PATTERN.test(emailEdit.value)) { problems.value = ["Enter a valid email address."]; return; }
  saving.value = true;
  try {
    detail.value = await store.updateSaleContact(detail.value.id, { contactEmail: emailEdit.value || null });
    emailEdit.open = false;
    flash("Email saved.");
  } catch (failure) { problems.value = [failure.message]; }
  finally { saving.value = false; }
}
const detailSection = ref("Overview");
const legacyEvidence = ref("");
const legacyMonths = ref("");
const legacyTerm = ref(null);
const financeRows = ref([]);
const financeMessage = ref("");
const financeOffset = ref(0);
const financeCount = ref(0);

async function openFinanceExceptions() {
  mode.value = "finance-exceptions";
  await loadFinance(0);
}

async function loadFinance(offset) {
  financeMessage.value = "Loading payment exceptions…";
  try {
    const result = await pueApi.listFinanceExceptions({ limit: 20, offset });
    financeRows.value = result.rows;
    financeOffset.value = offset;
    financeCount.value = result.count;
    financeMessage.value = "";
  } catch (failure) { financeMessage.value = failure.message; }
}

async function recheckFinance(item) {
  saving.value = true;
  try {
    const { results } = await pueApi.verifyAppliancePaystack(item.sale_id, item.reference);
    const outcome = results.find((row) => row.reference === item.reference);
    await loadFinance(financeOffset.value);
    flash(outcome?.status === "fulfilled" || outcome?.status === "already_fulfilled" ? "Payment confirmed."
      : outcome?.status === "failed" ? "Paystack closed the checkout without a payment." : "Payment still needs review.");
  } catch (failure) { financeMessage.value = failure.message; }
  finally { saving.value = false; }
}

async function syncSalePhone() {
  saving.value = true;
  try {
    const result = await pueApi.syncApplianceCrmPhone(detail.value.id);
    flash(result.status === "synced" ? "CRM phone confirmed." : "CRM phone could not be confirmed. Check the account mapping and existing phone in Management → Accounts.");
  } catch (failure) { flash(failure.message); }
  finally { saving.value = false; }
}

async function reconcileLegacy() {
  const months = legacyMonths.value.trim().split(/\r?\n/).map((line) => {
    const [due_on, amount, extra] = line.split(",").map((part) => part.trim());
    return { due_on, amount_minor: extra === undefined && /^\d+(\.\d{1,2})?$/.test(amount ?? "") ? minorFromNaira(amount) : null };
  });
  if (months.some((month) => !month.amount_minor || !/^\d{4}-\d{2}-\d{2}$/.test(month.due_on))) {
    problems.value = ["Enter each remaining month as YYYY-MM-DD, amount in naira."];
    return;
  }
  saving.value = true;
  problems.value = [];
  try {
    detail.value = await pueApi.reconcileLegacyPlan(detail.value.id, { evidence: legacyEvidence.value, term: legacyTerm.value, months });
    legacyEvidence.value = "";
    legacyMonths.value = "";
    legacyTerm.value = null;
    flash("Legacy repayment schedule saved.");
    await reload();
  } catch (failure) { problems.value = [failure.message]; }
  finally { saving.value = false; }
}
const resumeReason = ref("");
const saleEventLabels = { created: "Sale recorded", payment: "Payment received", completed: "Paid in full", cancelled: "Sale cancelled", repossessed: "Repossessed", resumed: "Payments resumed" };
const saleEvents = computed(() => [...(detail.value?.pue_appliance_sale_events ?? [])].sort((a,b) => Date.parse(b.created_at) - Date.parse(a.created_at)));

async function submitResume() {
  if (saving.value || resumeReason.value.length < 3) return;
  problems.value = [];
  saving.value = true;
  try {
    await pueApi.resumeApplianceSale(detail.value.id, { reason: resumeReason.value });
    resumeReason.value = "";
    await Promise.all([refreshDetail(), reload()]);
    flash("Payments resumed.");
  } catch (failure) { problems.value = [failure.message]; }
  finally { saving.value = false; }
}
async function openDetail(id, section = "Overview") {
  legacyEvidence.value = "";
  legacyMonths.value = "";
  legacyTerm.value = null;
  detailSection.value = section;
  emailEdit.open = false;
  recoveryDraft.id = "";
  resumeReason.value = "";
  detail.value = null;
  detailError.value = "";
  problems.value = [];
  Object.assign(end, { id, outcome: "repossessed", reason: "" });
  returnCheck.value = "";
  mode.value = "detail";
  try { detail.value = await store.getSale(id); } catch (failure) { detailError.value = failure.message; }
}
async function submitEnd() {
  problems.value = [];
  if (end.reason.trim().length < 3) { problems.value = ["Give a reason (at least 3 characters)."]; return; }
  saving.value = true;
  try {
    await store.endSale(end.id, { outcome: end.outcome, reason: end.reason.trim() });
    await Promise.all([refreshDetail(), reload()]);
    flash(end.outcome === "repossessed" ? "Appliance returned to stock." : "Sale cancelled and collections paused.");
  } catch (failure) {
    problems.value = [failure.message];
  } finally { saving.value = false; }
}

async function refreshDetail() { detail.value = await store.getSale(detail.value.id); }
const recoveryLabels = { open: "Open", contacted: "Contacted", promised: "Payment promised", scheduled: "Visit scheduled", resolved: "Resolved", cancelled: "Cancelled" };
const recoveryStatuses = Object.keys(recoveryLabels);
const recoveryDraft = reactive({ id: "", status: "open", promisedOn: "", visitOn: "", resolution: "" });
const recoveryFilter = ref("");
const recoveryPage = ref(1);
const recoveryPageSize = 20;
const recoveryTotal = ref(0);
const recoveryList = ref([]);
const recoveryListLoading = ref(false);
const recoveryListError = ref("");
let recoveryListRequest = 0;

function openRecoveryWorklist() {
  mode.value = "recovery-worklist";
  void loadRecoveryWorklist(1);
}

async function loadRecoveryWorklist(pageNumber) {
  const request = ++recoveryListRequest;
  recoveryPage.value = pageNumber;
  recoveryListLoading.value = true;
  recoveryListError.value = "";
  try {
    const result = await pueApi.listRecoveryCases({ limit: recoveryPageSize, offset: (pageNumber - 1) * recoveryPageSize, status: recoveryFilter.value });
    if (request !== recoveryListRequest) return;
    recoveryList.value = result.items;
    recoveryTotal.value = result.total;
  } catch (failure) {
    if (request === recoveryListRequest) recoveryListError.value = failure.message;
  } finally {
    if (request === recoveryListRequest) recoveryListLoading.value = false;
  }
}

function editRecovery(item) {
  problems.value = [];
  Object.assign(recoveryDraft, { id: item.id, status: item.status, promisedOn: item.promised_on ?? "", visitOn: item.visit_on ?? "", resolution: item.resolution ?? "" });
}

async function saveRecovery() {
  if (saving.value || !recoveryDraft.id) return;
  const { id, status, promisedOn, visitOn, resolution } = recoveryDraft;
  problems.value = [];
  saving.value = true;
  try {
    await store.updateRecoveryCase(id, { status, promisedOn: promisedOn || null, visitOn: visitOn || null, resolution: resolution || null });
    recoveryDraft.id = "";
    await refreshDetail();
    flash("Recovery case updated.");
  } catch (failure) {
    problems.value = [failure.message];
  } finally {
    saving.value = false;
  }
}

async function openRecovery() {
  problems.value = [];
  if (recovery.reason.trim().length < 3) { problems.value = ["Add a recovery reason or customer contact note."]; return; }
  saving.value = true;
  try { await store.createRecoveryCase(detail.value.id, { caseType: recovery.caseType, reason: recovery.reason.trim() }); recovery.reason = ""; await refreshDetail(); flash("Recovery case opened."); }
  catch (failure) { problems.value = [failure.message]; } finally { saving.value = false; }
}
async function submitMeterAction() {
  problems.value = [];
  if (meterAction.reason.trim().length < 3) { problems.value = ["Give a reason for the meter request."]; return; }
  saving.value = true;
  try { await store.requestMeterAction(detail.value.id, { action: meterAction.action, reason: meterAction.reason.trim(), source: "manual" }); meterAction.reason = ""; await refreshDetail(); flash("Meter action queued for provider confirmation."); }
  catch (failure) { problems.value = [failure.message]; } finally { saving.value = false; }
}

watch(() => sell.depositMethod, () => Object.assign(sell, { depositReference: "", depositReceipt: null, depositReceived: false }));
watch(() => [sell.total, sell.deposit, sell.saleType, sell.termMonths, sell.depositOn, sell.overdueAction, sell.graceDays], () => { sell.termsAccepted = false; });

const salesBusy = computed(() => store.salesLoading || store.salesRequest === 0);
const saleColumns = [
  { key: "customer", label: "Customer" }, { key: "appliance", label: "Appliance" },
  { key: "price", label: "Price" }, { key: "paid", label: "Paid" }, { key: "balance", label: "Balance" },
  { key: "due", label: "Next payment" }, { key: "status", label: "Status" }, { key: "actions", label: "Actions" },
];
const hasSaleFilters = computed(() => Boolean(accountSearch.value.trim() || statusFilter.value || typeFilter.value || overdueOnly.value));

function clearSaleFilters() {
  const hadSearch = Boolean(accountSearch.value);
  accountSearch.value = "";
  statusFilter.value = "";
  typeFilter.value = "";
  overdueOnly.value = false;
  page.value = 1;
  if (!hadSearch) void reload();
}

watch(accountSearch, () => {
  clearTimeout(accountSearchTimer);
  accountSearchTimer = setTimeout(() => { page.value = 1; void reload(); }, 300);
});
watch(() => props.repayments, () => {
  page.value = 1;
  close();
  void reload();
});
onMounted(async () => {
  await Promise.all([reload(), registry.loadOptions("appliance-types")]);
  if (typeof route.query.sale === "string" && /^[a-f0-9-]{36}$/i.test(route.query.sale)) {
    const id = route.query.sale;
    await openDetail(id);
    const reference = route.query.reference;
    if (detail.value && typeof reference === "string" && reference.startsWith("pue-appliance-") && canPay.value) {
      try {
        const outcome = await store.verifyPaystack(id);
        detail.value = outcome.sale;
        if (outcome.sale?.payments?.some((item) => item.method === "paystack" && item.reference === reference)) {
          flash("Paystack payment confirmed.");
          await reload();
        } else {
          flash("This Paystack payment has not settled. Check the payment history before collecting again.");
        }
      } catch (failure) { flash(failure.message); }
    }
  }
});
onBeforeUnmount(() => { clearTimeout(toastTimer); clearTimeout(searchTimer); clearTimeout(accountSearchTimer); });
</script>

<style scoped>
.apay-total { margin: 0; font-size: 1rem; }
.apay-methods { display: grid; grid-template-columns: repeat(auto-fit, minmax(130px, 1fr)); gap: 8px; border: 0; padding: 0; margin: 0; }
.apay-method { display: flex; align-items: center; gap: 8px; min-height: 44px; padding: 0 12px; border: 1px solid var(--acob-line); border-radius: var(--acob-radius-md); cursor: pointer; }
.apay-method.is-selected { border-color: currentColor; font-weight: 600; }
.asale-risk ul { margin: 6px 0 0; padding-inline-start: 18px; }
.sales-filters { display: grid; grid-template-columns: minmax(0, 2fr) repeat(2, minmax(0, 1fr)); }
.sales-filters > .reg-search { max-width: none; min-width: 0; width: 100%; }
.sale-detail-heading { display: flex; align-items: center; justify-content: space-between; gap: 8px; margin-bottom: 12px; }
.sale-detail-heading .reg-dialog-title { margin: 0; }
.sale-detail-sections { display: flex; flex-wrap: wrap; gap: 8px; margin-block: 12px; }
.sale-detail-sections button { min-height: 44px; }
.sale-completed { display: grid; gap: 4px; padding: 12px; margin-block: 12px; border: 1px solid var(--acob-line); border-radius: var(--acob-radius-md); }
.sale-detail-dialog .app-customer-bio dl { grid-template-columns: repeat(auto-fit, minmax(min(100%, 150px), 1fr)); }
.sales-overdue { display: inline-flex; align-items: center; gap: 8px; min-height: 44px; color: var(--acob-text); cursor: pointer; }
.sales-overdue input { flex: none; width: 18px; height: 18px; accent-color: var(--acob-accent); }
.sales-filter-meta .sales-overdue { border: 1px solid var(--acob-line); border-radius: var(--acob-radius-md); padding-inline: 12px; }
.sales-filter-meta .reg-count { margin-inline-start: auto; }
.app-sale-terms { margin: 16px 0; border: 1px solid var(--acob-line); border-radius: var(--acob-radius-md); padding: 8px 12px; }
.sales-filter-meta { grid-column: 1 / -1; display: flex; align-items: center; gap: 16px; flex-wrap: wrap; }
.sales-page .reg-head { align-items: center; gap: 10px; margin-bottom: 14px; }
.sales-page .reg-blurb { margin-top: 5px; }
.sales-page .sales-filters { gap: 8px; margin-bottom: 12px; }
.sales-filter-meta { min-height: 44px; }
.sales-empty { border: 1px solid var(--acob-line); border-radius: var(--acob-radius-md); }
.sales-progress { height: 3px; margin-bottom: 5px; overflow: hidden; border-radius: 999px; }
.sales-progress:has(span) { background: var(--acob-line); }
.sales-progress span { display: block; height: 100%; width: 30%; border-radius: inherit; background: var(--acob-accent-solid); animation: sales-progress-sweep 1.35s ease-in-out infinite; }
@keyframes sales-progress-sweep { from { transform: translateX(-100%); } to { transform: translateX(335%); } }
.sales-table-wrap { max-height: 65vh; }
.sales-table-wrap.is-refreshing .sales-row-actions { opacity: .7; }
.sales-table th { position: sticky; top: 0; z-index: 1; background: var(--acob-menu-bg); }
.sales-table :is(th, td) { padding: 10px 12px; vertical-align: middle; }
.sales-table .sale-cell--customer, .sales-table .sale-cell--appliance { white-space: normal; overflow-wrap: anywhere; min-width: 112px; }
.sale-secondary { display: block; color: var(--acob-muted); margin-top: 3px; font-size: 12px; }
.sale-secondary.app-overdue { color: var(--acob-danger); }
.sale-cell--price, .sale-cell--paid, .sale-cell--balance { text-align: end; font-variant-numeric: tabular-nums; }
.sales-row-actions { display: flex; justify-content: flex-end; align-items: center; gap: 6px; }
.sales-row-actions .reg-btn { min-height: 44px; padding-inline: 10px; }
.sale-mobile-label { display: none; }
.sale-skeleton-row .reg-skeleton { display: block; width: 76%; max-width: 94px; }
.sale-skeleton-row .sale-skeleton-secondary { width: 55%; height: 9px; margin-top: 6px; }
.sale-skeleton-row .sale-cell--customer .reg-skeleton:first-child,
.sale-skeleton-row .sale-cell--appliance .reg-skeleton:first-child { width: 88%; max-width: 176px; }
.sale-skeleton-row .sale-cell--status .reg-skeleton { width: 66px; max-width: 100%; height: 22px; }
.sale-skeleton-row .sale-cell--actions .reg-skeleton { width: 72px; height: 30px; margin-inline-start: auto; }
@media (prefers-reduced-motion: reduce) {
  .sales-progress span { width: 100%; animation: none; }
}
@media (max-width: 930px) {
  .sales-table-wrap { overflow: visible; max-height: none; background: transparent; border: 0; box-shadow: none; }
  .sales-table { display: block; width: 100%; }
  .sales-table thead { position: absolute; width: 1px; height: 1px; overflow: hidden; clip-path: inset(50%); }
  .sales-table tbody { display: grid; gap: 10px; }
  .sales-table tr { display: grid; grid-template-columns: repeat(3, minmax(0, 1fr)); grid-template-areas: "customer customer status" "appliance appliance appliance" "price paid balance" "due actions actions"; gap: 0 8px; padding: 11px 12px; border: 1px solid var(--acob-line); border-radius: var(--acob-radius-md); background: var(--acob-menu-bg); }
  .sales-table tr:hover td { background: transparent; }
  .sales-table td { display: block; padding: 5px 0; border: 0; text-align: start; white-space: normal; overflow-wrap: anywhere; }
  .sales-table .sale-cell--customer, .sales-table .sale-cell--appliance { min-width: 0; }
  .sale-cell--customer { grid-area: customer; }
  .sale-cell--status { grid-area: status; justify-self: end; }
  .sale-cell--appliance { grid-area: appliance; }
  .sale-cell--price { grid-area: price; }
  .sale-cell--paid { grid-area: paid; }
  .sale-cell--balance { grid-area: balance; }
  .sale-cell--due { grid-area: due; align-self: center; }
  .sale-cell--actions { grid-area: actions; align-self: center; }
  .sales-table .sale-cell--price, .sales-table .sale-cell--paid, .sales-table .sale-cell--balance { border-block: 1px solid var(--acob-line); padding-block: 8px; }
  .sale-skeleton-row :is(.sale-cell--price, .sale-cell--paid, .sale-cell--balance)::before { content: ""; display: block; width: 38%; height: 8px; margin: 2px 0 6px; border-radius: 999px; background: var(--acob-chip); }
  .sale-skeleton-row .sale-cell--due .reg-skeleton { height: 10px; }
  .sales-table .sale-skeleton-row .sale-cell--actions .reg-skeleton { height: 38px; }
  .sale-mobile-label { display: block; font-size: 12px; color: var(--acob-muted); margin-bottom: 2px; }
  .sales-row-actions { flex-wrap: wrap; }
}
@media (max-width: 720px) {
  .sale-detail-overlay { justify-items: end; padding: 0; }
  .sale-detail-overlay .sale-detail-dialog { width: min(100%, 460px); height: 100dvh; max-height: 100dvh; border-radius: var(--acob-radius-lg) 0 0 var(--acob-radius-lg); }

  .sales-filters { grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 8px; }
  .sales-filters > input { grid-column: 1 / -1; }
}
.app-pick { list-style: none; margin: 8px 0 0; padding: 0; display: grid; gap: 6px; max-height: 220px; overflow-y: auto; }
.app-pick-item { width: 100%; display: grid; gap: 2px; padding: 10px 14px; text-align: left; border: 1px solid var(--acob-line); border-radius: var(--acob-radius-md); background: var(--acob-surface); color: var(--acob-text); font: inherit; cursor: pointer; }
.app-pick-item:hover:not(:disabled) { background: var(--acob-surface-hover); border-color: var(--acob-brand-bright); }
.app-pick-item:disabled { opacity: .55; cursor: not-allowed; }
.app-pick-item small { color: var(--acob-muted); font-size: 12px; }
.app-chosen { margin: 8px 0 0; padding: 10px 14px; border-radius: var(--acob-radius-md); background: var(--color-success-soft); font-size: 14px; font-weight: 600; }
.app-plan { display: grid; gap: 4px; padding: 14px; border-radius: var(--acob-radius-md); background: var(--acob-surface); border: 1px solid var(--acob-line); }
.app-review { margin-bottom: 16px; }
.app-stepper { display: flex; align-items: center; gap: 8px; margin-bottom: 18px; }
.app-step { display: flex; align-items: center; gap: 7px; font-size: 13px; font-weight: 600; color: var(--acob-muted); white-space: nowrap; }
.app-step.is-active { color: var(--acob-text); }
.app-step.is-done { color: var(--acob-brand-bright); }
.app-step-dot { display: inline-grid; place-items: center; width: 24px; height: 24px; border-radius: 999px; border: 1px solid var(--acob-line); background: var(--acob-surface); font-size: 12px; font-weight: 700; }
.app-step.is-active .app-step-dot { border-color: var(--acob-brand-bright); background: var(--acob-brand-bright); color: #08120c; }
.app-step.is-done .app-step-dot { border-color: var(--acob-brand-bright); color: var(--acob-brand-bright); }
.app-step-line { flex: 1; height: 1px; background: var(--acob-line); min-width: 12px; }
.app-step-line.is-done { background: var(--acob-brand-bright); }
.app-plan span, .app-payment-total { font-variant-numeric: tabular-nums; }
.app-instalments, .app-schedule { display: grid; gap: 6px; max-height: 280px; overflow: auto; }
.app-instalments { grid-template-columns: repeat(2, minmax(0, 1fr)); }
.repayment-dialog .app-instalments { max-height: none; overflow: visible; }
.repayment-actions { position: sticky; bottom: 0; flex-wrap: wrap; background: var(--acob-menu-bg); padding: 12px; border-radius: var(--acob-radius-md); }
.repayment-actions .app-payment-total { flex-basis: 100%; margin: 0; }
.app-month { border: 1px solid var(--acob-line); border-radius: var(--acob-radius-md); background: var(--acob-surface); }
.app-month.is-selected { border-color: var(--acob-brand-bright); }
.app-month-body { display: grid; gap: 4px; padding: 12px; }
.app-month-body small { font-size: 12px; }
.app-instalment, .app-schedule-row { display: grid; grid-template-columns: auto 1fr auto; align-items: center; gap: 10px; padding: 10px 12px; border: 1px solid var(--acob-line); border-radius: var(--acob-radius-md); }
.app-instalment span { display: grid; }.app-instalment small { font-size: 12px; color: var(--acob-muted); }
.app-instalment.is-overdue, .app-schedule-row.overdue { border-color: var(--acob-danger); }.app-overdue { color: var(--acob-danger); font-weight: 700; }
.app-schedule-row { grid-template-columns: 1fr 1fr 1fr 1fr; font-size: 13px; }.app-schedule-row.paid { opacity: .7; }
.app-customer-bio dl { display: grid; grid-template-columns: repeat(2, minmax(0,1fr)); gap: 8px; }.app-customer-bio dl div { padding: 10px; border-radius: var(--acob-radius-md); background: var(--acob-surface); }.app-customer-bio dt { color: var(--acob-muted); font-size: 12px; }.app-customer-bio dd { margin: 2px 0 0; overflow-wrap: anywhere; }
@media (max-width: 640px) { .app-customer-bio dl { grid-template-columns: 1fr; }.app-schedule-row { grid-template-columns: 1fr 1fr; } }
</style>
