import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from 'react';
import type {
  AppData,
  BusinessProfile,
  CatalogItem,
  Client,
  Expense,
  Invoice,
  Lead,
  Page,
  PaymentRecord,
  Quote,
  Receipt,
  RecurringTemplate,
  ReminderLog,
} from '../types';
import {
  createAccount,
  loadData,
  loginAccount,
  logoutAccount,
  nextInvoiceNumber,
  nextQuoteNumber,
  nextReceiptNumber,
  persistWorkspace,
  resetDemo,
  getSessionEmail,
  defaultBusiness,
} from '../lib/storage';
import { addDaysISO, invoiceTotals, todayISO, uid } from '../lib/format';
import { isCloudEnabled } from '../lib/config';
import {
  cloudGetSession,
  cloudGetSubscription,
  cloudGetUser,
  cloudLoadWorkspace,
  cloudSaveWorkspace,
  cloudSignIn,
  cloudSignOut,
  cloudSignUp,
  getSupabase,
} from '../lib/supabase';
import { runDueRecurring } from '../lib/recurring';
import {
  applySnapshot,
  emptyWorkspaceData,
  ensureWorkspaces,
  snapshotFromData,
} from '../lib/workspaces';
import type { User } from '@supabase/supabase-js';
import { balanceCents, fromCents, isPaidInFull, toCents } from '../lib/money';

interface NavState {
  page: Page;
  invoiceId?: string;
  quoteId?: string;
  receiptId?: string;
}

interface AppContextValue {
  data: AppData;
  nav: NavState;
  cloudUser: User | null;
  cloudMode: boolean;
  cloudSyncing: boolean;
  cloudReady: boolean;
  go: (page: Page, id?: string) => void;
  updateBusiness: (patch: Partial<BusinessProfile>) => void;
  addClient: (client: Omit<Client, 'id' | 'createdAt'>) => Client;
  updateClient: (id: string, patch: Partial<Client>) => void;
  deleteClient: (id: string) => void;
  saveInvoice: (invoice: Invoice, isNew: boolean) => void;
  deleteInvoice: (id: string) => void;
  createBlankInvoice: (clientId?: string) => Invoice;
  duplicateInvoice: (id: string) => Invoice | null;
  recordPayment: (
    invoiceId: string,
    payment: Omit<PaymentRecord, 'id'>,
    issueReceipt: boolean,
  ) => Receipt | null;
  saveQuote: (quote: Quote, isNew: boolean) => void;
  deleteQuote: (id: string) => void;
  createBlankQuote: (clientId?: string) => Quote;
  convertQuoteToInvoice: (quoteId: string) => Invoice | null;
  saveCatalogItem: (item: CatalogItem, isNew: boolean) => void;
  deleteCatalogItem: (id: string) => void;
  saveExpense: (expense: Expense, isNew: boolean) => void;
  deleteExpense: (id: string) => void;
  deleteReceipt: (id: string) => void;
  importBackup: (json: string) => { ok: boolean; error?: string };
  exportBackup: () => string;
  getClient: (id: string) => Client | undefined;
  signup: (payload: {
    businessName: string;
    owner: string;
    email: string;
    password: string;
    phone: string;
  }) => Promise<{ ok: boolean; error?: string }>;
  login: (email: string, password: string) => Promise<{ ok: boolean; error?: string }>;
  logout: () => Promise<void>;
  refreshSubscription: () => Promise<void>;
  saveRecurring: (t: RecurringTemplate, isNew: boolean) => void;
  deleteRecurring: (id: string) => void;
  processRecurringNow: () => number;
  logReminder: (log: Omit<ReminderLog, 'id' | 'sentAt'>) => void;
  addLead: (lead: Omit<Lead, 'id' | 'createdAt' | 'status'>) => Lead;
  updateLead: (id: string, patch: Partial<Lead>) => void;
  deleteLead: (id: string) => void;
  switchWorkspace: (id: string) => void;
  createWorkspace: (name: string) => void;
  renameWorkspace: (id: string, name: string) => void;
  deleteWorkspace: (id: string) => void;
  stats: {
    outstanding: number;
    paidThisMonth: number;
    overdueCount: number;
    invoiceCount: number;
    clientCount: number;
    openQuotes: number;
    quotePipeline: number;
    expensesThisMonth: number;
    profitThisMonth: number;
    dueRecurring: number;
  };
  freeInvoiceLimit: number;
  freeQuoteLimit: number;
  canCreateInvoice: boolean;
  canCreateQuote: boolean;
  resetDemoData: () => void;
}

const AppContext = createContext<AppContextValue | null>(null);
const FREE_INVOICE_LIMIT = 8;
const FREE_QUOTE_LIMIT = 8;

function emptyWorkspace(partial?: Partial<BusinessProfile>): AppData {
  return ensureWorkspaces({
    business: { ...defaultBusiness(), ...partial },
    clients: [],
    invoices: [],
    quotes: [],
    catalog: [],
    expenses: [],
    receipts: [],
    recurring: [],
    reminders: [],
    workspaces: [],
    activeWorkspaceId: '',
    leads: [],
    session: { loggedIn: true },
  });
}

function normalizeLoaded(raw: AppData): AppData {
  return ensureWorkspaces({
    ...raw,
    catalog: raw.catalog || [],
    expenses: raw.expenses || [],
    receipts: raw.receipts || [],
    recurring: raw.recurring || [],
    reminders: raw.reminders || [],
    workspaces: raw.workspaces || [],
    activeWorkspaceId: raw.activeWorkspaceId || '',
    leads: raw.leads || [],
    invoices: (raw.invoices || []).map((i) => ({ ...i, payments: i.payments || [] })),
    session: { loggedIn: true },
  });
}

function mergePublicLeads(d: AppData): AppData {
  try {
    const key = 'hustledesk_public_leads_v1';
    const pub = JSON.parse(localStorage.getItem(key) || '[]') as Lead[];
    if (!pub.length) return d;
    const existing = new Set((d.leads || []).map((l) => l.id));
    const extra = pub.filter((l) => !existing.has(l.id));
    if (!extra.length) return d;
    return { ...d, leads: [...extra, ...(d.leads || [])] };
  } catch {
    return d;
  }
}

export function AppProvider({ children }: { children: ReactNode }) {
  const [data, setData] = useState<AppData>(() =>
    mergePublicLeads(ensureWorkspaces(loadData())),
  );
  const recurringRan = useRef(false);
  const [nav, setNav] = useState<NavState>({ page: 'landing' });
  const [cloudUser, setCloudUser] = useState<User | null>(null);
  const [cloudSyncing, setCloudSyncing] = useState(false);
  const [cloudReady, setCloudReady] = useState(!isCloudEnabled());
  const skipNextPersist = useRef(false);
  const syncTimer = useRef<ReturnType<typeof setTimeout> | null>(null);

  const cloudMode = isCloudEnabled();

  // Restore cloud session on boot
  useEffect(() => {
    if (!cloudMode) {
      setCloudReady(true);
      return;
    }
    let unsub: (() => void) | undefined;
    (async () => {
      try {
        const session = await cloudGetSession();
        if (session?.user) {
          setCloudUser(session.user);
          const remote = await cloudLoadWorkspace(session.user.id);
          if (remote) {
            skipNextPersist.current = true;
            setData(normalizeLoaded(remote));
          } else {
            // first cloud login: keep local empty structure with email
            setData((d) =>
              normalizeLoaded({
                ...d,
                business: {
                  ...d.business,
                  accountEmail: session.user.email || d.business.accountEmail,
                  email: session.user.email || d.business.email,
                },
                session: { loggedIn: true },
              }),
            );
          }
          const sub = await cloudGetSubscription(session.user.id);
          if (sub?.plan === 'pro' && sub.status === 'active') {
            setData((d) => ({ ...d, business: { ...d.business, plan: 'pro' } }));
          }
        }
        const sb = getSupabase();
        if (sb) {
          const { data: subData } = sb.auth.onAuthStateChange(async (event, sess) => {
            if (event === 'SIGNED_OUT') {
              setCloudUser(null);
            } else if (sess?.user) {
              setCloudUser(sess.user);
            }
          });
          unsub = () => subData.subscription.unsubscribe();
        }
      } catch (e) {
        console.warn('Cloud boot failed', e);
      } finally {
        setCloudReady(true);
      }
    })();
    return () => unsub?.();
  }, [cloudMode]);

  // Auto-run due recurring invoices once per session when logged in
  useEffect(() => {
    if (!data.session.loggedIn || recurringRan.current) return;
    recurringRan.current = true;
    setData((d) => {
      const { invoices, templates } = runDueRecurring(d.recurring || [], d.business);
      if (!invoices.length) return d;
      return {
        ...d,
        invoices: [...invoices, ...d.invoices],
        recurring: templates,
        business: {
          ...d.business,
          nextInvoiceNumber: (d.business.nextInvoiceNumber || 1) + invoices.length,
        },
      };
    });
  }, [data.session.loggedIn]);

  // Local multi-account persist
  useEffect(() => {
    const email = getSessionEmail() || data.business.accountEmail;
    if (email && data.session.loggedIn && !cloudUser) {
      persistWorkspace(email, data);
    }
  }, [data, cloudUser]);

  // Cloud debounced sync
  useEffect(() => {
    if (!cloudUser || !data.session.loggedIn) return;
    if (skipNextPersist.current) {
      skipNextPersist.current = false;
      return;
    }
    if (syncTimer.current) clearTimeout(syncTimer.current);
    syncTimer.current = setTimeout(async () => {
      try {
        setCloudSyncing(true);
        await cloudSaveWorkspace(cloudUser.id, data);
      } catch (e) {
        console.warn('Cloud sync failed', e);
      } finally {
        setCloudSyncing(false);
      }
    }, 900);
    return () => {
      if (syncTimer.current) clearTimeout(syncTimer.current);
    };
  }, [data, cloudUser]);

  const go = useCallback((page: Page, id?: string) => {
    if (page.startsWith('quote')) setNav({ page, quoteId: id });
    else if (page.startsWith('invoice')) setNav({ page, invoiceId: id });
    else if (page === 'receipts') setNav({ page, receiptId: id });
    else setNav({ page });
    window.scrollTo({ top: 0, behavior: 'smooth' });
  }, []);

  const updateBusiness = useCallback((patch: Partial<BusinessProfile>) => {
    setData((d) => ({ ...d, business: { ...d.business, ...patch } }));
  }, []);

  const addClient = useCallback((client: Omit<Client, 'id' | 'createdAt'>) => {
    const full: Client = { ...client, id: uid('cli'), createdAt: new Date().toISOString() };
    setData((d) => ({ ...d, clients: [full, ...d.clients] }));
    return full;
  }, []);

  const updateClient = useCallback((id: string, patch: Partial<Client>) => {
    setData((d) => ({
      ...d,
      clients: d.clients.map((c) => (c.id === id ? { ...c, ...patch } : c)),
    }));
  }, []);

  const deleteClient = useCallback((id: string) => {
    setData((d) => ({ ...d, clients: d.clients.filter((c) => c.id !== id) }));
  }, []);

  const saveInvoice = useCallback((invoice: Invoice, isNew: boolean) => {
    setData((d) => {
      if (isNew) {
        return {
          ...d,
          invoices: [invoice, ...d.invoices],
          business: {
            ...d.business,
            nextInvoiceNumber: (d.business.nextInvoiceNumber || 1) + 1,
          },
        };
      }
      return { ...d, invoices: d.invoices.map((i) => (i.id === invoice.id ? invoice : i)) };
    });
  }, []);

  const deleteInvoice = useCallback((id: string) => {
    setData((d) => ({ ...d, invoices: d.invoices.filter((i) => i.id !== id) }));
  }, []);

  const createBlankInvoice = useCallback(
    (clientId?: string): Invoice => ({
      id: uid('inv'),
      number: nextInvoiceNumber(data.business),
      clientId: clientId || data.clients[0]?.id || '',
      issueDate: todayISO(),
      dueDate: addDaysISO(7),
      status: 'draft',
      items: [{ id: uid('li'), description: '', unit: 'unit', quantity: 1, unitPrice: 0 }],
      taxRate: 16,
      discount: 0,
      notes: data.business.notes || '',
      amountPaid: 0,
      payments: [],
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
    }),
    [data.business, data.clients],
  );

  const duplicateInvoice = useCallback(
    (id: string): Invoice | null => {
      const src = data.invoices.find((i) => i.id === id);
      if (!src) return null;
      if (data.business.plan !== 'pro' && data.invoices.length >= FREE_INVOICE_LIMIT) return null;
      const copy: Invoice = {
        ...src,
        id: uid('inv'),
        number: nextInvoiceNumber(data.business),
        status: 'draft',
        amountPaid: 0,
        payments: [],
        issueDate: todayISO(),
        dueDate: addDaysISO(7),
        items: src.items.map((it) => ({ ...it, id: uid('li') })),
        createdAt: new Date().toISOString(),
        updatedAt: new Date().toISOString(),
        quoteId: undefined,
        shareId: undefined,
      };
      setData((d) => ({
        ...d,
        invoices: [copy, ...d.invoices],
        business: {
          ...d.business,
          nextInvoiceNumber: (d.business.nextInvoiceNumber || 1) + 1,
        },
      }));
      return copy;
    },
    [data.invoices, data.business],
  );

  const recordPayment = useCallback(
    (invoiceId: string, payment: Omit<PaymentRecord, 'id'>, issueReceipt: boolean): Receipt | null => {
      let created: Receipt | null = null;
      setData((d) => {
        const inv = d.invoices.find((i) => i.id === invoiceId);
        if (!inv) return d;
        const pay: PaymentRecord = { ...payment, id: uid('pay') };
        // Integer-cents arithmetic: no float drift, no 0.01 epsilon.
        const paidCents = toCents(inv.amountPaid || 0) + toCents(pay.amount);
        const amountPaid = fromCents(paidCents);
        const { cents } = invoiceTotals(inv.items, inv.taxRate, inv.discount);
        let status = inv.status;
        if (isPaidInFull(cents.total, amountPaid)) status = 'paid';
        else if (paidCents > 0) status = 'partial';

        const invoices = d.invoices.map((i) =>
          i.id === invoiceId
            ? {
                ...i,
                amountPaid,
                status,
                payments: [...(i.payments || []), pay],
                updatedAt: new Date().toISOString(),
              }
            : i,
        );

        let receipts = d.receipts;
        let business = d.business;
        if (issueReceipt) {
          created = {
            id: uid('rct'),
            number: nextReceiptNumber(d.business),
            invoiceId,
            clientId: inv.clientId,
            date: pay.date,
            amount: pay.amount,
            method: pay.method,
            reference: pay.reference,
            createdAt: new Date().toISOString(),
          };
          receipts = [created, ...d.receipts];
          business = {
            ...d.business,
            nextReceiptNumber: (d.business.nextReceiptNumber || 1) + 1,
          };
        }
        return { ...d, invoices, receipts, business };
      });
      return created;
    },
    [],
  );

  const saveQuote = useCallback((quote: Quote, isNew: boolean) => {
    setData((d) => {
      if (isNew) {
        return {
          ...d,
          quotes: [quote, ...d.quotes],
          business: {
            ...d.business,
            nextQuoteNumber: (d.business.nextQuoteNumber || 1) + 1,
          },
        };
      }
      return { ...d, quotes: d.quotes.map((q) => (q.id === quote.id ? quote : q)) };
    });
  }, []);

  const deleteQuote = useCallback((id: string) => {
    setData((d) => ({ ...d, quotes: d.quotes.filter((q) => q.id !== id) }));
  }, []);

  const createBlankQuote = useCallback(
    (clientId?: string): Quote => ({
      id: uid('qt'),
      number: nextQuoteNumber(data.business),
      clientId: clientId || data.clients[0]?.id || '',
      issueDate: todayISO(),
      validUntil: addDaysISO(14),
      status: 'draft',
      items: [{ id: uid('li'), description: '', unit: 'unit', quantity: 1, unitPrice: 0 }],
      taxRate: 16,
      discount: 0,
      notes: data.business.quoteNotes || '',
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
    }),
    [data.business, data.clients],
  );

  const convertQuoteToInvoice = useCallback(
    (quoteId: string): Invoice | null => {
      const quote = data.quotes.find((q) => q.id === quoteId);
      if (!quote) return null;
      if (data.business.plan !== 'pro' && data.invoices.length >= FREE_INVOICE_LIMIT) return null;
      const inv: Invoice = {
        id: uid('inv'),
        number: nextInvoiceNumber(data.business),
        clientId: quote.clientId,
        issueDate: todayISO(),
        dueDate: addDaysISO(7),
        status: 'sent',
        items: quote.items.map((it) => ({ ...it, id: uid('li') })),
        taxRate: quote.taxRate,
        discount: quote.discount,
        notes: `Converted from quotation ${quote.number}.\n${quote.notes || ''}`,
        amountPaid: 0,
        payments: [],
        quoteId: quote.id,
        createdAt: new Date().toISOString(),
        updatedAt: new Date().toISOString(),
      };
      setData((d) => ({
        ...d,
        invoices: [inv, ...d.invoices],
        business: {
          ...d.business,
          nextInvoiceNumber: (d.business.nextInvoiceNumber || 1) + 1,
        },
        quotes: d.quotes.map((q) =>
          q.id === quoteId
            ? {
                ...q,
                status: 'converted' as const,
                convertedInvoiceId: inv.id,
                updatedAt: new Date().toISOString(),
              }
            : q,
        ),
      }));
      return inv;
    },
    [data.quotes, data.business, data.invoices.length],
  );

  const saveCatalogItem = useCallback((item: CatalogItem, isNew: boolean) => {
    setData((d) => ({
      ...d,
      catalog: isNew ? [item, ...d.catalog] : d.catalog.map((c) => (c.id === item.id ? item : c)),
    }));
  }, []);

  const deleteCatalogItem = useCallback((id: string) => {
    setData((d) => ({ ...d, catalog: d.catalog.filter((c) => c.id !== id) }));
  }, []);

  const saveExpense = useCallback((expense: Expense, isNew: boolean) => {
    setData((d) => ({
      ...d,
      expenses: isNew
        ? [expense, ...d.expenses]
        : d.expenses.map((e) => (e.id === expense.id ? expense : e)),
    }));
  }, []);

  const deleteExpense = useCallback((id: string) => {
    setData((d) => ({ ...d, expenses: d.expenses.filter((e) => e.id !== id) }));
  }, []);

  const deleteReceipt = useCallback((id: string) => {
    setData((d) => ({ ...d, receipts: d.receipts.filter((r) => r.id !== id) }));
  }, []);

  const exportBackup = useCallback(() => JSON.stringify(data, null, 2), [data]);

  const importBackup = useCallback((json: string) => {
    try {
      const parsed = JSON.parse(json) as AppData;
      if (!parsed.business || !Array.isArray(parsed.invoices)) {
        return { ok: false, error: 'Invalid backup file.' };
      }
      setData(normalizeLoaded({ ...parsed, session: { loggedIn: true } }));
      return { ok: true };
    } catch {
      return { ok: false, error: 'Could not parse JSON backup.' };
    }
  }, []);

  const getClient = useCallback(
    (id: string) => data.clients.find((c) => c.id === id),
    [data.clients],
  );

  const signup = useCallback(
    async (payload: {
      businessName: string;
      owner: string;
      email: string;
      password: string;
      phone: string;
    }) => {
      if (cloudMode) {
        try {
          const result = await cloudSignUp(payload.email, payload.password, {
            businessName: payload.businessName,
            owner: payload.owner,
            phone: payload.phone,
          });
          const user = result.user;
          if (!user) {
            return {
              ok: true,
              error: undefined,
            };
          }
          // email confirmation may be required
          if (!result.session) {
            return {
              ok: true,
              error: 'Account created. Check your email to confirm, then log in.',
            };
          }
          setCloudUser(user);
          const ws = emptyWorkspace({
            name: payload.businessName.trim(),
            owner: payload.owner.trim(),
            phone: payload.phone.trim(),
            email: payload.email.trim().toLowerCase(),
            accountEmail: payload.email.trim().toLowerCase(),
            onboardingDone: true,
          });
          setData(ws);
          await cloudSaveWorkspace(user.id, ws);
          return { ok: true };
        } catch (e) {
          return { ok: false, error: e instanceof Error ? e.message : 'Signup failed' };
        }
      }

      const res = createAccount(payload.email, payload.password, {
        name: payload.businessName.trim(),
        owner: payload.owner.trim(),
        phone: payload.phone.trim(),
      });
      if (!res.ok) return { ok: false, error: res.error };
      setData(res.data);
      return { ok: true };
    },
    [cloudMode],
  );

  const login = useCallback(
    async (email: string, password: string) => {
      if (cloudMode) {
        try {
          const result = await cloudSignIn(email, password);
          const user = result.user;
          setCloudUser(user);
          const remote = await cloudLoadWorkspace(user.id);
          if (remote) {
            skipNextPersist.current = true;
            let next = normalizeLoaded(remote);
            const sub = await cloudGetSubscription(user.id);
            if (sub?.plan === 'pro' && sub.status === 'active') {
              next = { ...next, business: { ...next.business, plan: 'pro' } };
            }
            setData(next);
          } else {
            setData(
              emptyWorkspace({
                email: user.email || email,
                accountEmail: user.email || email,
                onboardingDone: true,
              }),
            );
          }
          return { ok: true };
        } catch (e) {
          // fall back to local if cloud fails and local demo exists
          const local = loginAccount(email, password);
          if (local.ok) {
            setData(local.data);
            return { ok: true };
          }
          return { ok: false, error: e instanceof Error ? e.message : 'Login failed' };
        }
      }

      const res = loginAccount(email, password);
      if (!res.ok) return { ok: false, error: res.error };
      setData(res.data);
      return { ok: true };
    },
    [cloudMode],
  );

  const logout = useCallback(async () => {
    if (cloudMode) await cloudSignOut();
    logoutAccount();
    setCloudUser(null);
    setData((d) => ({ ...d, session: { loggedIn: false } }));
    setNav({ page: 'landing' });
  }, [cloudMode]);

  const refreshSubscription = useCallback(async () => {
    const user = cloudUser || (await cloudGetUser());
    if (!user) return;
    const sub = await cloudGetSubscription(user.id);
    if (sub?.plan === 'pro' && sub.status === 'active') {
      setData((d) => ({ ...d, business: { ...d.business, plan: 'pro' } }));
    }
  }, [cloudUser]);

  const resetDemoData = useCallback(() => {
    setCloudUser(null);
    recurringRan.current = false;
    setData(ensureWorkspaces(resetDemo()));
    setNav({ page: 'dashboard' });
  }, []);

  const saveRecurring = useCallback((t: RecurringTemplate, isNew: boolean) => {
    setData((d) => ({
      ...d,
      recurring: isNew
        ? [t, ...(d.recurring || [])]
        : (d.recurring || []).map((x) => (x.id === t.id ? t : x)),
    }));
  }, []);

  const deleteRecurring = useCallback((id: string) => {
    setData((d) => ({ ...d, recurring: (d.recurring || []).filter((x) => x.id !== id) }));
  }, []);

  const processRecurringNow = useCallback(() => {
    let count = 0;
    setData((d) => {
      const { invoices, templates } = runDueRecurring(d.recurring || [], d.business, 12);
      count = invoices.length;
      if (!invoices.length) return d;
      return {
        ...d,
        invoices: [...invoices, ...d.invoices],
        recurring: templates,
        business: {
          ...d.business,
          nextInvoiceNumber: (d.business.nextInvoiceNumber || 1) + invoices.length,
        },
      };
    });
    return count;
  }, []);

  const logReminder = useCallback((log: Omit<ReminderLog, 'id' | 'sentAt'>) => {
    const full: ReminderLog = {
      ...log,
      id: uid('rem'),
      sentAt: new Date().toISOString(),
    };
    setData((d) => ({ ...d, reminders: [full, ...(d.reminders || [])] }));
  }, []);

  const addLead = useCallback((lead: Omit<Lead, 'id' | 'createdAt' | 'status'>) => {
    const full: Lead = {
      ...lead,
      id: uid('lead'),
      status: 'new',
      createdAt: new Date().toISOString(),
    };
    setData((d) => ({ ...d, leads: [full, ...(d.leads || [])] }));
    // also persist publicly for landing without full session
    try {
      const key = 'hustledesk_public_leads_v1';
      const prev = JSON.parse(localStorage.getItem(key) || '[]') as Lead[];
      localStorage.setItem(key, JSON.stringify([full, ...prev].slice(0, 200)));
    } catch {
      /* ignore */
    }
    return full;
  }, []);

  const updateLead = useCallback((id: string, patch: Partial<Lead>) => {
    setData((d) => ({
      ...d,
      leads: (d.leads || []).map((l) => (l.id === id ? { ...l, ...patch } : l)),
    }));
  }, []);

  const deleteLead = useCallback((id: string) => {
    setData((d) => ({ ...d, leads: (d.leads || []).filter((l) => l.id !== id) }));
  }, []);

  const switchWorkspace = useCallback((id: string) => {
    setData((d) => {
      const ensured = ensureWorkspaces(d);
      const current = snapshotFromData(ensured, ensured.activeWorkspaceId);
      const list = ensured.workspaces.map((w) =>
        w.id === current.id ? current : w,
      );
      // ensure current is in list
      if (!list.find((w) => w.id === current.id)) list.unshift(current);
      const target = list.find((w) => w.id === id);
      if (!target) return d;
      return applySnapshot({ ...ensured, workspaces: list }, target);
    });
  }, []);

  const createWorkspace = useCallback((name: string) => {
    setData((d) => {
      const ensured = ensureWorkspaces(d);
      const current = snapshotFromData(ensured, ensured.activeWorkspaceId);
      const list = ensured.workspaces.map((w) => (w.id === current.id ? current : w));
      if (!list.find((w) => w.id === current.id)) list.unshift(current);
      const snap = emptyWorkspaceData(
        name.trim() || 'New client business',
        ensured.business.accountEmail || ensured.business.email,
      );
      snap.business.isAccountant = true;
      return applySnapshot(
        {
          ...ensured,
          workspaces: [snap, ...list],
          business: { ...ensured.business, isAccountant: true },
        },
        snap,
      );
    });
  }, []);

  const renameWorkspace = useCallback((id: string, name: string) => {
    setData((d) => ({
      ...d,
      workspaces: (d.workspaces || []).map((w) =>
        w.id === id ? { ...w, name, business: { ...w.business, name } } : w,
      ),
      business:
        d.activeWorkspaceId === id ? { ...d.business, name } : d.business,
    }));
  }, []);

  const deleteWorkspace = useCallback((id: string) => {
    setData((d) => {
      const list = (d.workspaces || []).filter((w) => w.id !== id);
      if (!list.length) return d;
      if (d.activeWorkspaceId === id) {
        return applySnapshot({ ...d, workspaces: list }, list[0]);
      }
      return { ...d, workspaces: list };
    });
  }, []);

  const stats = useMemo(() => {
    const now = new Date();
    const month = now.getMonth();
    const year = now.getFullYear();
    // Aggregate in integer cents; convert to major units once at the end.
    let outstandingCents = 0;
    let paidThisMonthCents = 0;
    let overdueCount = 0;
    let quotePipelineCents = 0;
    let openQuotes = 0;
    let expensesThisMonthCents = 0;

    for (const inv of data.invoices) {
      const { cents } = invoiceTotals(inv.items, inv.taxRate, inv.discount);
      const balance = balanceCents(cents.total, inv.amountPaid);
      if (inv.status !== 'paid' && inv.status !== 'draft') outstandingCents += balance;
      if (inv.status === 'overdue') overdueCount += 1;
      for (const p of inv.payments || []) {
        const d = new Date(p.date);
        if (d.getMonth() === month && d.getFullYear() === year) paidThisMonthCents += toCents(p.amount);
      }
      if (inv.status === 'paid' && !(inv.payments || []).length) {
        const d = new Date(inv.updatedAt || inv.issueDate);
        if (d.getMonth() === month && d.getFullYear() === year) paidThisMonthCents += cents.total;
      }
    }

    for (const q of data.quotes) {
      if (q.status === 'sent' || q.status === 'draft' || q.status === 'accepted') {
        openQuotes += 1;
        quotePipelineCents += invoiceTotals(q.items, q.taxRate, q.discount).cents.total;
      }
    }

    for (const e of data.expenses) {
      const d = new Date(e.date);
      if (d.getMonth() === month && d.getFullYear() === year) expensesThisMonthCents += toCents(e.amount);
    }
    const outstanding = fromCents(outstandingCents);
    const paidThisMonth = fromCents(paidThisMonthCents);
    const quotePipeline = fromCents(quotePipelineCents);
    const expensesThisMonth = fromCents(expensesThisMonthCents);

    const today = todayISO();
    const dueRecurring = (data.recurring || []).filter(
      (r) => r.active && r.nextRun <= today,
    ).length;

    return {
      outstanding,
      paidThisMonth,
      overdueCount,
      invoiceCount: data.invoices.length,
      clientCount: data.clients.length,
      openQuotes,
      quotePipeline,
      expensesThisMonth,
      profitThisMonth: fromCents(paidThisMonthCents - expensesThisMonthCents),
      dueRecurring,
    };
  }, [data]);

  const canCreateInvoice =
    data.business.plan === 'pro' || data.invoices.length < FREE_INVOICE_LIMIT;
  const canCreateQuote =
    data.business.plan === 'pro' || data.quotes.length < FREE_QUOTE_LIMIT;

  const value: AppContextValue = {
    data,
    nav,
    cloudUser,
    cloudMode,
    cloudSyncing,
    cloudReady,
    go,
    updateBusiness,
    addClient,
    updateClient,
    deleteClient,
    saveInvoice,
    deleteInvoice,
    createBlankInvoice,
    duplicateInvoice,
    recordPayment,
    saveQuote,
    deleteQuote,
    createBlankQuote,
    convertQuoteToInvoice,
    saveCatalogItem,
    deleteCatalogItem,
    saveExpense,
    deleteExpense,
    deleteReceipt,
    importBackup,
    exportBackup,
    getClient,
    signup,
    login,
    logout,
    refreshSubscription,
    saveRecurring,
    deleteRecurring,
    processRecurringNow,
    logReminder,
    addLead,
    updateLead,
    deleteLead,
    switchWorkspace,
    createWorkspace,
    renameWorkspace,
    deleteWorkspace,
    stats,
    freeInvoiceLimit: FREE_INVOICE_LIMIT,
    freeQuoteLimit: FREE_QUOTE_LIMIT,
    canCreateInvoice,
    canCreateQuote,
    resetDemoData,
  };

  return <AppContext.Provider value={value}>{children}</AppContext.Provider>;
}

export function useApp() {
  const ctx = useContext(AppContext);
  if (!ctx) throw new Error('useApp must be used within AppProvider');
  return ctx;
}
