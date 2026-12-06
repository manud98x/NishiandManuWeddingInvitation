import { getStore } from '@netlify/blobs';
import { timingSafeEqual, randomUUID } from 'node:crypto';
const reply = (data, status = 200) => Response.json(data, {status, headers:{'Cache-Control':'no-store'}});
export default async function(request) {
    const secret = process.env.INVITE_ADMIN_SECRET;
    if (!secret) return reply({error:'Admin secret is not configured.'},500);
    const a = Buffer.from(secret), b = Buffer.from(request.headers.get('x-admin-secret') || '');
    if (a.length !== b.length || !timingSafeEqual(a,b)) return reply({error:'Unauthorized.'},401);
    try {
        const store = getStore('wedding-budget');
        const key = 'registry';
        const registry = await store.get(key,{type:'json',consistency:'strong'}) || {expenses:[]};
        if (!Array.isArray(registry.expenses)) return reply({error:'Invalid budget registry.'},500);
        if (registry.payments === undefined) registry.payments = [];
        if (!Array.isArray(registry.payments)) return reply({error:'Invalid payment registry.'},500);
        if (request.method === 'GET') return reply({expenses:registry.expenses,payments:registry.payments});
        if (request.method !== 'POST') return reply({error:'Method not allowed.'},405);
        let body; try { body = await request.json(); } catch { return reply({error:'Invalid request.'},400); }
        if (!body || typeof body !== 'object') return reply({error:'Invalid request.'},400);
        if (body.action === 'savePayment') {
            const {expenseId, side, amount, date} = body;
            const note = typeof body.note === 'string' ? body.note.trim() : '';
            if (!registry.expenses.some(e=>e.id===expenseId) || !['manu','nishi'].includes(side) || typeof amount!=='number' || !Number.isFinite(amount) || amount<0.01 || amount>1000000000 || typeof date!=='string' || !/^\d{4}-\d{2}-\d{2}$/.test(date) || !Number.isFinite(Date.parse(date)) || new Date(date).toISOString().slice(0,10)!==date || note.length>500) return reply({error:'Enter a valid expense, paying side, amount and date.'},400);
            const existing = body.id ? registry.payments.find(p=>p.id===body.id) : null;
            if (body.id && !existing) return reply({error:'Payment not found.'},404);
            if (!existing && registry.payments.length>=5000) return reply({error:'Payment limit reached.'},400);
            const now = new Date().toISOString();
            const payment = {id:existing?.id || randomUUID(), expenseId, side, amount:Math.round(amount*100)/100, date, note, createdAt:existing?.createdAt || now, updatedAt:now};
            if(existing) registry.payments=registry.payments.map(p=>p.id===payment.id?payment:p); else registry.payments.push(payment);
        } else if (body.action === 'deletePayment') {
            if (!registry.payments.some(p=>p.id===body.id)) return reply({error:'Payment not found.'},404);
            registry.payments=registry.payments.filter(p=>p.id!==body.id);
        } else if (body.action === 'delete') {
            if (registry.payments.some(p=>p.expenseId===body.id)) return reply({error:'This expense has logged payments. Remove or reassign them before deleting it.'},409);
            if (!registry.expenses.some(e=>e.id===body.id)) return reply({error:'Expense not found.'},404);
            registry.expenses = registry.expenses.filter(e=>e.id!==body.id);
        } else if (body.action === 'save') {
            const name = typeof body.name === 'string' ? body.name.trim() : '';
            const amount = body.amount;
            if (!name || name.length>150 || !['shared','guest'].includes(body.type) || typeof amount!=='number' || !Number.isFinite(amount) || amount<0 || amount>1000000000) return reply({error:'Enter a valid name, type and amount.'},400);
            const now = new Date().toISOString();
            const existing = body.id ? registry.expenses.find(e=>e.id===body.id) : null;
            if (body.id && !existing) return reply({error:'Expense not found.'},404);
            if (!existing && registry.expenses.length>=500) return reply({error:'Expense limit reached.'},400);
            const expense = {id:existing?.id || randomUUID(), name, type:body.type, amount:Math.round(amount*100)/100, createdAt:existing?.createdAt || now, updatedAt:now};
            if (existing) registry.expenses = registry.expenses.map(e=>e.id===expense.id?expense:e); else registry.expenses.push(expense);
        } else return reply({error:'Unknown action.'},400);
        await store.setJSON(key,registry);
        return reply({expenses:registry.expenses,payments:registry.payments});
    } catch (error) { console.error('Budget operation failed',error); return reply({error:'Unable to access the budget.'},500); }
}
