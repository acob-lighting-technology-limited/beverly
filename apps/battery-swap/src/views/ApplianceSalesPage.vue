<template>
  <section class="reg" :aria-label="repayments ? 'Appliance repayments' : 'Appliance sales'" :data-testid="repayments ? 'appliance-repayments-page' : 'appliance-sales-page'">
    <header class="reg-head">
      <div>
        <h1 class="reg-title">{{ repayments ? 'Appliance repayments' : 'Appliance sales' }}</h1>
        <p class="reg-blurb">{{ repayments ? 'Find a repayment plan, review the schedule and arrears, and collect or verify payments.' : 'Track appliance sales, deposits and outstanding balances.' }}</p>
      </div>
      <button v-if="canEdit && !repayments" type="button" class="reg-btn reg-btn--primary" data-testid="asale-add" @click="openSell">Sell an appliance</button>
    </header>

    <div class="reg-tools sales-filters">
      <input v-model="accountSearch" type="search" class="reg-input" :aria-label="repayments ? 'Search repayment accounts' : 'Search appliance sales'" placeholder="Customer, phone, meter or serial number" maxlength="80" :data-testid="repayments ? 'repayment-search' : 'asale-search'" />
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
        <label class="reg-help"><input v-model="overdueOnly" type="checkbox" data-testid="asale-overdue-filter" @change="if (overdueOnly) statusFilter = 'active'; page = 1; reload()" /> Overdue only</label>
        <span class="reg-count" aria-live="polite">{{ store.sales.total }} {{ store.sales.total === 1 ? 'sale' : 'sales' }}</span>
      </div>
    </div>

    <p v-if="toast" class="reg-toast" role="status" data-testid="asale-toast">{{ toast }}</p>
    <div v-if="store.salesError" class="reg-alert" role="alert" data-testid="asale-error">
      <span>{{ store.salesError }}</span>
      <button type="button" class="reg-btn" @click="reload">Try again</button>
    </div>

    <div class="reg-table-wrap">
      <table class="reg-table">
        <thead>
          <tr>
            <th scope="col">Customer</th><th scope="col">Appliance</th><th scope="col">Price</th><th scope="col">Paid</th>
            <th scope="col">Balance</th><th scope="col">Next payment</th><th scope="col">Status</th><th scope="col"><span class="reg-sr">Actions</span></th>
          </tr>
        </thead>
        <tbody v-if="store.salesLoading">
          <tr v-for="n in 5" :key="n" aria-hidden="true"><td v-for="c in 8" :key="c"><span class="reg-skeleton" /></td></tr>
        </tbody>
        <tbody v-else-if="store.sales.items.length">
          <tr v-for="sale in store.sales.items" :key="sale.id" :data-testid="`asale-row-${sale.id}`">
            <td>{{ sale.customers?.full_name ?? '—' }}<br /><small class="reg-help">{{ sale.customers?.phone ?? '' }}{{ sale.meter_id ? ` · meter ${sale.meter_id}` : '' }}</small></td>
            <td>{{ sale.pue_appliances?.pue_appliance_types?.name ?? '—' }}<br /><small class="reg-help">{{ sale.pue_appliances?.serial_number ?? '' }}</small></td>
            <td>{{ nairaFromMinor(sale.total_minor) }}</td>
            <td>{{ nairaFromMinor(sale.paidMinor) }}</td>
            <td><strong>{{ nairaFromMinor(sale.balanceMinor) }}</strong><br v-if="repayments && sale.status === 'active' && overdueBalance(sale)" /><small v-if="repayments && sale.status === 'active' && overdueBalance(sale)" class="app-overdue">{{ nairaFromMinor(overdueBalance(sale)) }} overdue</small></td>
            <td><span v-if="nextInstalment(sale)" :class="{ 'app-overdue': isOverdue(nextInstalment(sale)) }">{{ formatDue(nextInstalment(sale)) }}</span><span v-else>—</span></td>
            <td><span :class="['reg-badge', `reg-badge--${sale.status}`]">{{ sale.status }}</span></td>
            <td class="reg-actions">
              <button type="button" class="reg-btn" :data-testid="`asale-view-${sale.id}`" @click="openDetail(sale.id)">Details</button>
              <button v-if="canEdit && sale.status === 'active'" type="button" class="reg-btn reg-btn--primary" :data-testid="`asale-pay-${sale.id}`" @click="openPay(sale)">Record payment</button>
            </td>
          </tr>
        </tbody>
      </table>
      <div v-if="!store.salesLoading && !store.sales.items.length && !store.salesError" class="reg-empty" data-testid="asale-empty">
        <p class="reg-empty-title">{{ accountSearch || statusFilter || typeFilter || overdueOnly ? 'No matching records' : repayments ? 'No repayment plans found' : 'No appliance sales yet' }}</p>
        <p class="reg-empty-note">{{ accountSearch || statusFilter || typeFilter || overdueOnly ? 'Try a different search or change the filters.' : repayments ? 'Create an instalment sale from Appliance sales.' : 'Add a catalogue item and unit before recording a sale.' }}</p>
        <button v-if="canEdit && !statusFilter && !repayments" type="button" class="reg-btn reg-btn--primary" @click="openSell">Sell an appliance</button>
      </div>
    </div>

    <nav v-if="pageCount > 1" class="reg-pager" aria-label="Pages">
      <button type="button" class="reg-btn" :disabled="page <= 1" @click="goTo(page - 1)">Previous</button>
      <span>Page {{ page }} of {{ pageCount }}</span>
      <button type="button" class="reg-btn" :disabled="page >= pageCount" @click="goTo(page + 1)">Next</button>
    </nav>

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
                  <span>{{ c.phone ?? 'No phone' }}{{ c.status !== 'active' ? ` · ${c.status}` : '' }}</span>
                  <small>{{ c.meters.length ? `Meters: ${c.meters.join(', ')}` : 'No meter on file' }}</small>
                </button>
              </li>
            </ul>
            <p v-else-if="customerQuery.trim().length >= 2 && !store.customers.length && !sell.customer && !store.customersError" class="reg-help">No Beverly customer matches. Appliance customers must already exist in the Beverly CRM.</p>
            <p v-if="sell.customer" class="app-chosen" data-testid="asale-customer-chosen">
              <strong>{{ sell.customer.full_name }}</strong><br />{{ sell.customer.phone ?? 'No phone on account' }}<br />{{ sell.customer.meters.length ? `Meter${sell.customer.meters.length > 1 ? 's' : ''}: ${sell.customer.meters.join(', ')}` : 'No meter under this customer account' }}
              <button type="button" class="swap-link" @click="clearCustomer">Change</button>
            </p>
          </div>
          <div v-if="sell.customer" class="reg-field">
            <label class="reg-label" for="asale-contact-phone">Appliance contact phone (optional)</label>
            <input id="asale-contact-phone" v-model.trim="sell.contactPhone" type="tel" autocomplete="tel" maxlength="40" class="reg-input" data-testid="asale-contact-phone" aria-describedby="asale-contact-help" />
            <p id="asale-contact-help" class="reg-help">Save a number for this sale linked to the selected customer and meter. Their sign-in phone stays separate.</p>
          </div>
          <div v-if="sell.customer" class="reg-field">
            <label class="reg-label" for="asale-meter">Meter (optional)</label>
            <select id="asale-meter" v-model="sell.meterId" class="reg-input" data-testid="asale-meter">
              <option value="">No meter</option>
              <option v-for="m in sell.customer.meters" :key="m" :value="m">{{ m }}</option>
            </select>
          </div>
        </div>

        <div v-else-if="sellStep === 2">
          <div class="reg-field">
            <label class="reg-label" for="asale-unit">Appliance unit <span class="reg-req" aria-hidden="true">*</span></label>
            <select id="asale-unit" v-model="sell.applianceId" class="reg-input" data-testid="asale-unit" @change="onUnitChosen">
              <option value="">Choose…</option>
              <option v-for="u in unitChoices" :key="u.id" :value="u.id">{{ u.label }}</option>
            </select>
            <p v-if="!unitChoices.length" class="reg-help">No units are in stock. Register units under Appliance units.</p>
          </div>

          <div class="reg-field">
            <label class="reg-label" for="asale-type">Payment</label>
            <select id="asale-type" v-model="sell.saleType" class="reg-input" data-testid="asale-type">
              <option value="instalment">Instalment</option>
              <option value="full">Full payment</option>
            </select>
          </div>
          <div class="reg-field">
            <label class="reg-label" for="asale-total">Price (₦) <span class="reg-req" aria-hidden="true">*</span></label>
            <input id="asale-total" v-model="sell.total" class="reg-input" inputmode="decimal" autocomplete="off" data-testid="asale-total" />
          </div>
          <div class="reg-field">
            <label class="reg-label" for="asale-deposit">{{ sell.saleType === 'full' ? 'Paid now (₦)' : 'Initial deposit — 10% (₦)' }}</label>
            <input id="asale-deposit" v-model="sell.deposit" class="reg-input" inputmode="decimal" autocomplete="off" data-testid="asale-deposit" :readonly="sell.saleType === 'instalment'" />
            <p class="reg-help">{{ sell.saleType === 'full' ? 'Enter the whole price if the customer has paid, or leave empty.' : 'Calculated automatically from the contract price.' }}</p>
          </div>
        </div>

        <div v-else>
          <div class="app-plan app-review" data-testid="asale-review-summary">
            <strong>{{ sell.customer?.full_name ?? 'Customer' }}</strong>
            <span>{{ selectedUnitLabel }} · {{ nairaFromMinor(minorFromNaira(sell.total)) }}</span>
            <small>{{ sell.saleType === 'instalment' ? `10% deposit: ${nairaFromMinor(Math.round((minorFromNaira(sell.total) ?? 0) / 10))}` : `Paid now: ${sell.deposit === '' ? '₦0.00' : nairaFromMinor(minorFromNaira(sell.deposit))}` }}{{ sell.meterId ? ` · Meter ${sell.meterId}` : '' }}</small>
          </div>
          <template v-if="sell.saleType === 'instalment'">
            <div class="reg-field"><label class="reg-label" for="asale-term">Payment term</label><select id="asale-term" v-model.number="sell.termMonths" class="reg-input" data-testid="asale-term"><option :value="13">13 months</option><option :value="18">18 months</option><option :value="24">24 months</option></select></div>
            <div class="reg-field"><label class="reg-label" for="asale-first-due">First repayment date</label><input id="asale-first-due" v-model="sell.firstDueOn" type="date" class="reg-input" data-testid="asale-first-due" /></div>
            <div class="app-plan" data-testid="asale-plan-preview"><strong>{{ sell.termMonths }} fixed repayments</strong><span>{{ nairaFromMinor(planPreview.monthlyMinor) }} per month</span><small>Final month: {{ nairaFromMinor(planPreview.finalMinor) }} · Remaining after deposit: {{ nairaFromMinor(planPreview.remainingMinor) }}</small></div>
            <div class="reg-field"><label class="reg-label" for="asale-overdue-action">If a payment becomes overdue</label><select id="asale-overdue-action" v-model="sell.overdueAction" class="reg-input" data-testid="asale-overdue-action"><option value="manual">Manual review</option><option value="notify">Notify and open recovery review</option><option value="disconnect" :disabled="!sell.meterId || !isSuperAdmin">Request meter disconnect after grace period</option></select><p class="reg-help">Only a super admin can enable disconnect requests. Automation never claims the meter changed without provider confirmation.</p></div>
            <div class="reg-field"><label class="reg-label" for="asale-grace">Grace period (days)</label><input id="asale-grace" v-model.number="sell.graceDays" type="number" min="0" max="60" class="reg-input" data-testid="asale-grace" /></div>
          </template>
          <div v-if="sell.deposit !== ''" class="reg-field">
            <label class="reg-label" for="asale-method">Paid by</label>
            <select id="asale-method" v-model="sell.depositMethod" class="reg-input" data-testid="asale-method">
              <option v-for="[value, label] in METHODS" :key="value" :value="value">{{ label }}</option>
            </select>
          </div>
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
        <h2 id="apay-title" class="reg-dialog-title">Record a payment</h2>
        <template v-if="pay.scheduled">
        <p class="reg-help">Select the exact months being paid. Paying early settles those months without changing the agreed contract price.</p>
        <div class="app-instalments" data-testid="apay-instalments">
          <div v-for="item in pay.instalments" :key="item.id" class="app-month" :class="{ 'is-selected': pay.instalmentIds.includes(item.id) }">
            <label v-if="item.status === 'scheduled'" class="app-month-body">
              <span><input v-model="pay.instalmentIds" type="checkbox" :value="item.id" :disabled="saving || !!pay.checkout" :data-testid="`apay-month-${item.instalment_number}`" /> Month {{ item.instalment_number }}</span>
              <strong>{{ nairaFromMinor(item.amount_minor - item.paid_minor) }}</strong>
              <small>{{ formatDue(item) }}</small>
            </label>
            <details v-else class="app-month-body" :data-testid="`apay-month-detail-${item.instalment_number}`">
              <summary>Month {{ item.instalment_number }} · {{ item.status === 'paid' ? 'Paid' : item.status }}</summary>
              <strong>{{ nairaFromMinor(item.paid_minor) }}</strong>
              <p v-if="item.paid_at">Paid {{ new Date(item.paid_at).toLocaleString('en-GB', { timeZone: 'Africa/Lagos' }) }}</p>
              <p v-for="payment in pay.payments.filter((entry) => entry.pue_appliance_payment_allocations?.some((allocation) => allocation.instalment_id === item.id))" :key="payment.id">
                {{ payment.method }}<template v-if="payment.reference"> · {{ payment.reference }}</template>
                <a v-if="payment.receiptUrl" :href="payment.receiptUrl" target="_blank" rel="noopener noreferrer">View receipt</a>
              </p>
            </details>
          </div>
        </div>
        </template>
        <p v-if="pay.manualEnabled === false" class="reg-help" data-testid="apay-manual-disabled">{{ pay.scheduled ? 'Manual repayments are turned off. Select months to pay with Paystack.' : 'Manual repayments are turned off. This sale has no monthly schedule for Paystack.' }}</p>
        <template v-if="pay.manualEnabled === true">
        <label v-if="!pay.scheduled" class="app-month app-month-body">
          <span><input v-model="pay.balanceSelected" type="checkbox" :disabled="saving" data-testid="apay-full-balance" /> Pay outstanding balance</span>
          <strong>{{ nairaFromMinor(pay.balanceMinor) }}</strong>
        </label>
        <div class="reg-field">
          <label class="reg-label" for="apay-method">Paid by</label>
          <select id="apay-method" v-model="pay.method" class="reg-input" data-testid="apay-method">
            <option v-for="[value, label] in METHODS" :key="value" :value="value">{{ label }}</option>
          </select>
        </div>
        <div v-if="pay.scheduled" class="reg-field"><label class="reg-label" for="apay-receipt">Payment receipt</label><input id="apay-receipt" type="file" accept="image/jpeg,image/png,image/webp,application/pdf" class="reg-input" data-testid="apay-receipt" @change="pay.receipt = $event.target.files?.[0] ?? null" /><p class="reg-help">JPG, PNG, WebP or PDF, up to 5 MB.</p></div>
        <div v-if="pay.scheduled" class="reg-field"><label class="reg-label" for="apay-note">Note</label><input id="apay-note" v-model="pay.note" class="reg-input" maxlength="300" data-testid="apay-note" /></div>
        <div class="reg-field">
          <label class="reg-label" for="apay-ref">Reference</label>
          <input id="apay-ref" v-model="pay.reference" class="reg-input" autocomplete="off" placeholder="Transfer or receipt number" data-testid="apay-ref" />
        </div>
        </template>
        <ul v-if="problems.length" class="reg-problems" role="alert" data-testid="apay-problems"><li v-for="p in problems" :key="p">{{ p }}</li></ul>
        <div class="reg-dialog-actions repayment-actions">
          <p v-if="pay.scheduled" class="app-payment-total" aria-live="polite">{{ pay.instalmentIds.length }} selected · <strong>{{ nairaFromMinor(selectedPaymentMinor) }}</strong></p>
          <button v-if="pay.scheduled && !pay.checkout" type="button" class="reg-btn" :disabled="!pay.instalmentIds.length || saving" data-testid="apay-paystack" @click="startPaystack">Create Paystack checkout</button>
          <a v-if="pay.checkout" class="reg-btn reg-btn--primary" :href="pay.checkout.authorizationUrl" target="_blank" rel="noopener noreferrer" data-testid="apay-paystack-open">Open Paystack checkout</a>
          <button v-if="pay.scheduled" type="button" class="reg-btn" :disabled="saving" data-testid="apay-paystack-verify" @click="verifyPaystack">Check payment</button>
          <button type="button" class="reg-btn" @click="close">Cancel</button>
          <button v-if="pay.manualEnabled === true" type="submit" class="reg-btn reg-btn--primary" :disabled="saving || !!pay.checkout || (pay.scheduled ? !pay.instalmentIds.length : !pay.balanceSelected)" data-testid="apay-save">{{ saving ? 'Saving…' : 'Record payment' }}</button>
        </div>
      </form>
    </div>

    <!-- Details -->
    <div v-if="mode === 'detail'" class="reg-overlay" @click.self="close" @keydown.esc="close">
      <div v-dialog-focus tabindex="-1" class="reg-dialog" role="dialog" aria-modal="true" aria-labelledby="adet-title" data-testid="asale-detail">
        <h2 id="adet-title" class="reg-dialog-title">Sale details</h2>
        <p v-if="detailError" class="reg-problems" role="alert">{{ detailError }}</p>
        <template v-else-if="detail">
          <p class="reg-help">{{ detail.customers?.full_name }} · {{ detail.pue_appliances?.pue_appliance_types?.name }} ({{ detail.pue_appliances?.serial_number }})</p>
          <section class="app-customer-bio" data-testid="asale-customer-bio"><h3 class="live-sub">Customer account</h3><dl><div><dt>Name</dt><dd>{{ detail.customers?.full_name ?? '—' }}</dd></div><div><dt>Phone</dt><dd>{{ detail.customers?.phone ?? '—' }}</dd></div><div><dt>Email</dt><dd>{{ detail.customers?.email ?? '—' }}</dd></div><div><dt>Meter</dt><dd>{{ detail.meter_id ?? '—' }}</dd></div><div><dt>All account meters</dt><dd>{{ detail.customers?.customer_meters?.map((m) => m.meter_id).join(', ') || '—' }}</dd></div><div><dt>Account status</dt><dd>{{ detail.customers?.status ?? '—' }}</dd></div></dl></section>
          <dl class="live-metrics">
            <div><dt>Price</dt><dd>{{ nairaFromMinor(detail.total_minor) }}</dd></div>
            <div><dt>Paid</dt><dd>{{ nairaFromMinor(detail.paidMinor) }}</dd></div>
            <div><dt>Balance</dt><dd>{{ nairaFromMinor(detail.balanceMinor) }}</dd></div>
            <div><dt>Status</dt><dd>{{ detail.status }}</dd></div>
          </dl>
          <h3 class="live-sub">Payments</h3>
          <p v-if="detail.contact_phone" class="reg-help" data-testid="asale-saved-contact">Appliance contact: <a :href="`tel:${detail.contact_phone}`">{{ detail.contact_phone }}</a></p>
          <ul v-if="detail.payments.length" class="swap-receipt" data-testid="asale-payments">
            <li v-for="p in detail.payments" :key="p.id">{{ nairaFromMinor(p.amount_minor) }} by {{ p.method }}{{ p.reference ? ` (${p.reference})` : '' }} · {{ new Date(p.created_at).toLocaleDateString() }} <a v-if="p.receiptUrl" :href="p.receiptUrl" target="_blank" rel="noopener">View receipt</a></li>
          </ul>
          <p v-else class="reg-help">No payments recorded yet.</p>

          <template v-if="detail.sale_type === 'instalment'">
            <h3 class="live-sub">Repayment schedule</h3>
            <p v-if="detail.term_months" class="reg-help">{{ detail.term_months }} months · {{ nairaFromMinor(detail.deposit_minor) }} deposit · {{ sortedInstalments(detail).filter((item) => item.status === 'paid').length }} months paid<span v-if="detail.status === 'active'"> · {{ nairaFromMinor(overdueBalance(detail)) }} overdue</span></p>
            <button v-if="canEdit && detail.status === 'active'" class="reg-btn reg-btn--primary" type="button" data-testid="repayment-collect-from-plan" @click="openPay(detail)">Collect payment</button>
            <div class="app-schedule" data-testid="asale-schedule"><div v-for="item in sortedInstalments(detail)" :key="item.id" :class="['app-schedule-row', item.status, { overdue: isOverdue(item) }]"><span>Month {{ item.instalment_number }}</span><span>{{ new Date(`${item.due_on}T00:00:00`).toLocaleDateString('en-GB') }}</span><strong>{{ nairaFromMinor(item.amount_minor) }}</strong><span>{{ item.status === 'paid' ? 'Paid' : isOverdue(item) ? 'Overdue' : 'Upcoming' }}</span></div></div>
          </template>

          <div v-if="canEdit && detail.status === 'active'" class="swap-cancel">
            <h3 class="live-sub">Overdue and recovery</h3>
            <select v-model="recovery.caseType" class="reg-input" data-testid="recovery-type"><option value="overdue">Overdue follow-up</option><option value="cancellation">Cancellation review</option><option value="repossession">Repossession case</option></select>
            <input v-model="recovery.reason" class="reg-input" placeholder="Reason and customer contact notes" data-testid="recovery-reason" />
            <div class="reg-dialog-actions"><button type="button" class="reg-btn" data-testid="recovery-open" @click="openRecovery">Open recovery case</button></div>
            <ul v-if="detail.pue_appliance_recovery_cases?.length" class="swap-receipt"><li v-for="item in detail.pue_appliance_recovery_cases" :key="item.id">{{ item.case_type }} · {{ item.status }} — {{ item.reason }}</li></ul>
          </div>

          <div v-if="isSuperAdmin && detail.status === 'active' && detail.meter_id" class="swap-cancel">
            <h3 class="live-sub">Meter control</h3><p class="reg-help">The request stays pending until a configured meter provider confirms the physical relay state.</p>
            <select v-model="meterAction.action" class="reg-input" data-testid="meter-action"><option value="disconnect">Request disconnect</option><option value="reconnect">Request reconnect</option></select>
            <input v-model="meterAction.reason" class="reg-input" placeholder="Reason" data-testid="meter-action-reason" />
            <button type="button" class="reg-btn" data-testid="meter-action-save" @click="submitMeterAction">Create provider request</button>
          </div>

          <div v-if="canEdit && detail.status === 'active'" class="swap-cancel">
            <label class="reg-label" for="aend-outcome">End this sale</label>
            <select id="aend-outcome" v-model="end.outcome" class="reg-input" data-testid="aend-outcome">
              <option value="repossessed">Repossessed (unit returns to stock)</option>
              <option value="cancelled">Cancelled (unit returns to stock)</option>
            </select>
            <input v-model="end.reason" class="reg-input" style="margin-top: 8px" placeholder="Reason" autocomplete="off" data-testid="aend-reason" />
            <p class="reg-help">Money already received stays on record.</p>
            <ul v-if="problems.length" class="reg-problems" role="alert"><li v-for="p in problems" :key="p">{{ p }}</li></ul>
            <button type="button" class="reg-btn" style="margin-top: 8px" :disabled="saving" data-testid="aend-save" @click="submitEnd">End sale</button>
          </div>
        </template>
        <div class="reg-dialog-actions"><button type="button" class="reg-btn" @click="close">Close</button></div>
      </div>
    </div>
  </section>
</template>

<script setup>
/** Appliance sales: who bought which unit, what they have paid, what they owe. Server data only. */
import { computed, onBeforeUnmount, onMounted, reactive, ref, watch } from "vue";
import { useRoute } from "vue-router";
import { usePueAppliancesStore } from "../stores/pue-appliances-store.js";
import { usePueRegistryStore } from "../stores/pue-registry-store.js";
import { useBatterySwapAuthStore } from "../stores/auth";
import { minorFromNaira, nairaFromMinor, pueApi } from "../services/pue-api.js";
import { recordLabel } from "../services/registry-config.js";

const store = usePueAppliancesStore();
const props = defineProps({ repayments: Boolean });
const dialogCleanups = new WeakMap();
const vDialogFocus = {
  mounted(dialog) {
    const opener = document.activeElement;
    const controls = () => [...dialog.querySelectorAll('button, input, select, textarea, summary, a[href], [tabindex]')]
      .filter((element) => element.tabIndex >= 0 && !element.matches(':disabled') && element.getClientRects().length);
    function keepFocus(event) {
      if (!dialog.contains(event.target)) dialog.focus();
    }
    function trapTab(event) {
      if (event.key !== 'Tab') return;
      const items = controls();
      const index = items.indexOf(document.activeElement);
      if (index === -1 || (event.shiftKey ? index === 0 : index === items.length - 1)) {
        event.preventDefault();
        (items[event.shiftKey ? items.length - 1 : 0] ?? dialog).focus();
      }
    }
    dialog.addEventListener('keydown', trapTab);
    document.addEventListener('focusin', keepFocus);
    dialog.focus();
    dialogCleanups.set(dialog, () => {
      dialog.removeEventListener('keydown', trapTab);
      document.removeEventListener('focusin', keepFocus);
      if (opener instanceof HTMLElement && opener.isConnected) opener.focus();
    });
  },
  beforeUnmount(dialog) { dialogCleanups.get(dialog)?.(); },
};
const route = useRoute();
const accountSearch = ref("");
let accountSearchTimer;
const registry = usePueRegistryStore();
const auth = useBatterySwapAuthStore();
const OPERATOR_ROLES = ["super-admin", "operations-manager", "operations-officer"];
const canEdit = computed(() => OPERATOR_ROLES.includes(auth.user?.role ?? ""));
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
const sell = reactive({ customer: null, meterId: "", contactPhone: "", applianceId: "", saleType: "instalment", total: "", deposit: "", depositMethod: "cash", termMonths: 18, firstDueOn: "", overdueAction: "manual", graceDays: 5 });
const pay = reactive({ id: "", balanceMinor: 0, instalments: [], instalmentIds: [], method: "cash", reference: "", receipt: null, note: "", key: "", checkout: null });
const end = reactive({ id: "", outcome: "repossessed", reason: "" });
const recovery = reactive({ caseType: "overdue", reason: "" });
const meterAction = reactive({ action: "disconnect", reason: "" });
let toastTimer = null;
let searchTimer = null;

const unitChoices = computed(() =>
  (registry.options["appliance-units"] ?? []).filter((u) => u.status === "in_stock").map((u) => ({ id: u.id, label: recordLabel("appliance-units", u) }))
);
const selectedUnitLabel = computed(() => unitChoices.value.find((u) => u.id === sell.applianceId)?.label ?? "Appliance unit");
const planPreview = computed(() => {
  const total = minorFromNaira(sell.total) ?? 0;
  const deposit = Math.round(total * 0.1);
  const remaining = Math.max(0, total - deposit);
  const monthly = sell.termMonths ? Math.floor(remaining / sell.termMonths) : 0;
  return { remainingMinor: remaining, monthlyMinor: monthly, finalMinor: sell.termMonths ? remaining - monthly * (sell.termMonths - 1) : 0 };
});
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
  const nextMonth = new Date(); nextMonth.setMonth(nextMonth.getMonth() + 1);
  Object.assign(sell, { customer: null, meterId: "", applianceId: "", saleType: "instalment", total: "", deposit: "", depositMethod: "cash", termMonths: 18, firstDueOn: nextMonth.toISOString().slice(0, 10), overdueAction: "manual", graceDays: 5 });
  customerQuery.value = "";
  store.customers = [];
  problems.value = [];
  mode.value = "sell";
  await Promise.all([registry.loadOptions("appliance-units"), registry.loadOptions("appliance-types")]);
}
function validateSellStep(step) {
  problems.value = [];
  if (step === 1) {
    if (!sell.customer) problems.value.push("Choose a Beverly customer.");
    return problems.value.length === 0;
  }
  const total = minorFromNaira(sell.total);
  const deposit = sell.saleType === "instalment" ? Math.round((total ?? 0) / 10) : sell.deposit === "" ? 0 : minorFromNaira(sell.deposit);
  if (step === 2) {
    if (!sell.applianceId) problems.value.push("Choose an appliance unit.");
    if (total === null || total <= 0) problems.value.push("Enter the price in naira.");
    if (deposit === null) problems.value.push("Enter the amount in naira, or leave it empty.");
    if (total && deposit !== null && deposit > total) problems.value.push("The amount cannot be more than the price.");
    if (sell.saleType === "full" && deposit && total && deposit !== total) problems.value.push("A full sale takes the whole price, or nothing yet.");
    return problems.value.length === 0;
  }
  return true;
}
function nextSellStep() {
  if (!validateSellStep(sellStep.value)) return;
  sellStep.value = Math.min(3, sellStep.value + 1);
}
function prevSellStep() {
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
function pickCustomer(customer) {
  sell.customer = customer;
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
  problems.value = [];
  const total = minorFromNaira(sell.total);
  const deposit = sell.saleType === "instalment" ? Math.round((total ?? 0) / 10) : sell.deposit === "" ? 0 : minorFromNaira(sell.deposit);
  if (!sell.customer) problems.value.push("Choose a Beverly customer.");
  if (!sell.applianceId) problems.value.push("Choose an appliance unit.");
  if (total === null || total <= 0) problems.value.push("Enter the price in naira.");
  if (deposit === null) problems.value.push("Enter the amount in naira, or leave it empty.");
  if (total && deposit !== null && deposit > total) problems.value.push("The amount cannot be more than the price.");
  if (sell.saleType === "full" && deposit && total && deposit !== total) problems.value.push("A full sale takes the whole price, or nothing yet.");
  if (sell.saleType === "instalment" && !sell.firstDueOn) problems.value.push("Choose the first repayment date.");
  if (sell.overdueAction === "disconnect" && !sell.meterId) problems.value.push("Link a customer meter before choosing automated disconnect requests.");
  if (problems.value.length) return;
  saving.value = true;
  try {
    await store.sell({
      applianceId: sell.applianceId, customerId: sell.customer.id, meterId: sell.meterId || null, saleType: sell.saleType,
      contactPhone: sell.contactPhone || null,
      totalMinor: total, depositMinor: deposit, depositMethod: sell.depositMethod,
      termMonths: sell.saleType === "instalment" ? sell.termMonths : null, firstDueOn: sell.saleType === "instalment" ? sell.firstDueOn : null,
      overdueAction: sell.overdueAction, graceDays: sell.graceDays
    });
    mode.value = null;
    flash("Sale recorded.");
    await Promise.all([reload(), registry.loadOptions("appliance-units")]);
  } catch (failure) {
    problems.value = [failure.message];
  } finally { saving.value = false; }
}

async function openPay(sale) {
  // One key per dialog: a retry after a dropped connection can never record the money twice.
  let full;
  try { full = await store.getSale(sale.id); }
  catch (failure) { flash(failure.message); return; }
  Object.assign(pay, { id: sale.id, balanceMinor: full.balanceMinor, instalments: sortedInstalments(full), payments: full.payments ?? [], instalmentIds: [], method: "cash", reference: "", receipt: null, note: "", key: crypto.randomUUID(), checkout: null });
  problems.value = [];
  mode.value = "pay";
  Object.assign(pay, { scheduled: Boolean(full.term_months), balanceSelected: false, manualEnabled: null });
  try { pay.manualEnabled = (await pueApi.getAppliancePaymentSettings()).manualPaymentsEnabled; }
  catch (failure) { problems.value = [failure.message]; }
}
async function submitPay() {
  if (pay.checkout || pay.manualEnabled !== true) return;
  problems.value = [];
  const amountMinor = pay.balanceMinor;
  if (pay.scheduled && !pay.instalmentIds.length) problems.value.push("Select at least one repayment month.");
  if (!pay.scheduled && (!pay.balanceSelected || amountMinor <= 0)) problems.value.push("Select the outstanding balance to record payment.");
  if (problems.value.length) return;
  saving.value = true;
  try {
    let receiptPath = null;
    if (pay.scheduled) {
      if (pay.receipt) receiptPath = await store.createReceiptUpload(pay.id, pay.receipt);
      await store.recordScheduledPayment(pay.id, { instalmentIds: pay.instalmentIds, method: pay.method, reference: pay.reference.trim() || null, receiptPath, note: pay.note.trim() || null }, pay.key);
    } else {
      await store.recordPayment(pay.id, { amountMinor, method: pay.method, reference: pay.reference.trim() || null }, pay.key);
    }
    mode.value = null;
    flash("Payment recorded.");
    await reload();
  } catch (failure) {
    problems.value = [failure.message];
  } finally { saving.value = false; }
}
async function startPaystack() {
  problems.value = [];
  if (!pay.instalmentIds.length) { problems.value = ["Select at least one repayment month."]; return; }
  saving.value = true;
  try { pay.checkout = await store.startPaystack(pay.id, pay.instalmentIds); }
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
      flash("Paystack payment confirmed.");
      await reload();
    } else if (pay.checkout && outcome.results?.some((item) => item.reference === pay.checkout.reference && item.status === "failed")) {
      pay.checkout = null;
      problems.value = ["Paystack closed this checkout without settling the selected months. You can start another checkout."];
    } else {
      const pending = outcome.results?.find((item) => item.status === "ignored" || item.status === "blocked");
      if (pending?.authorizationUrl && /^https:\/\/checkout\.paystack\.com\//.test(pending.authorizationUrl)) {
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

async function openDetail(id) {
  detail.value = null;
  detailError.value = "";
  problems.value = [];
  Object.assign(end, { id, outcome: "repossessed", reason: "" });
  mode.value = "detail";
  try { detail.value = await store.getSale(id); } catch (failure) { detailError.value = failure.message; }
}
async function submitEnd() {
  problems.value = [];
  if (end.reason.trim().length < 3) { problems.value = ["Give a reason (at least 3 characters)."]; return; }
  saving.value = true;
  try {
    await store.endSale(end.id, { outcome: end.outcome, reason: end.reason.trim() });
    mode.value = null;
    flash("Sale ended.");
    await reload();
  } catch (failure) {
    problems.value = [failure.message];
  } finally { saving.value = false; }
}

async function refreshDetail() { detail.value = await store.getSale(detail.value.id); }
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

watch(() => [sell.total, sell.saleType], () => {
  if (sell.saleType === "instalment") sell.deposit = sell.total ? String(Math.round((minorFromNaira(sell.total) ?? 0) / 10) / 100) : "";
});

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
  if (props.repayments && typeof route.query.sale === "string" && /^[a-f0-9-]{36}$/i.test(route.query.sale)) {
    const id = route.query.sale;
    await openDetail(id);
    const reference = route.query.reference;
    if (detail.value && typeof reference === "string" && reference.startsWith("pue-appliance-") && canEdit.value) {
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
.sales-filters { display: grid; grid-template-columns: minmax(0, 2fr) repeat(2, minmax(0, 1fr)); }
.sales-filters > .reg-search { max-width: none; min-width: 0; width: 100%; }
.sales-filter-meta { grid-column: 1 / -1; display: flex; align-items: center; gap: 16px; flex-wrap: wrap; }
@media (max-width: 720px) {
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
