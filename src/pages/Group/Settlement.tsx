import type { ReactNode } from 'react';
import { round as npRound, plus, minus } from 'number-precision';
import { useTranslation } from 'react-i18next';
import { Link, useParams } from 'react-router-dom';
import { ArrowRight, ArrowLeftRight, Check, Undo2, PiggyBank, ChevronDown, Info } from 'lucide-react';

import { useGroupContext } from '../../context/GroupContext';
import { generateId } from '../../utils/id';
import { computeSettlement, type Transfer } from '../../utils/settlement';
import { formatMoney } from '../../utils/money';
import { sumAmounts } from '../../utils/transaction';
import { Avatar } from '../../components/Avatar';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import { Badge } from '@/components/ui/badge';
import { cn } from '@/lib/utils';
import type { Transaction } from '../../types';

const SETTLED_EPS = 0.005;

// Settle-up amounts reuse the transaction split palette: receiving (credit, "a receber") = emerald,
// owing (debit, "a pagar") = amber — the same green/orange as the Paid-by / Consumed-by columns.
const settleAmount = (positive: boolean) =>
	positive ? 'text-emerald-600 dark:text-emerald-400' : 'text-amber-600 dark:text-amber-400';

// Shared row for the Top-ups / Recorded-payments lists: left content + amount + Undo.
function UndoRow({ children, amount, onUndo }: { children: ReactNode; amount: number; onUndo: () => void }) {
	const { t, i18n } = useTranslation();
	return (
		<li className="border-border/60 flex items-center gap-2 rounded-lg border px-3 py-2">
			{children}
			<span className="tnum ml-auto shrink-0 font-semibold">{formatMoney(amount, i18n.language)}</span>
			<Button
				type="button"
				size="sm"
				variant="ghost"
				className="text-muted-foreground hover:text-destructive shrink-0"
				onClick={onUndo}
			>
				<Undo2 /> {t('UNDO')}
			</Button>
		</li>
	);
}

export function GroupSettlement() {
	const { t, i18n } = useTranslation();
	const { groupId } = useParams();
	const { data: group, updateGroup, currentMemberId, currentMember } = useGroupContext();
	const { balances, transfers, holderId } = computeSettlement(group);

	const nameOf = (id: string) => group.members?.find((m) => m.id === id)?.name || id;
	const txns = group.transactions || [];
	const recordedTransfers = txns.filter((tx) => tx.type === 'transfer');
	const recordedTopups = txns.filter((tx) => tx.type === 'topup');

	const deposited: Record<string, number> = {};
	for (const tx of recordedTopups) {
		for (const [id, amount] of Object.entries(tx.paidBy)) deposited[id] = plus(deposited[id] || 0, amount);
	}
	// Total top-up cash the holder physically keeps on behalf of the whole group.
	const heldPool = sumAmounts(deposited);
	const hasPool = heldPool > SETTLED_EPS;

	// Per-member net to settle: everyone uses their raw balance, except the holder, whose position
	// is offset by the pool they hold for the group (balance − pool).
	const netOf = (memberId: string, balance: number) =>
		memberId === holderId ? npRound(minus(balance, heldPool), 2) : balance;

	// Summary cards: the current user's own position, and (when there's a pot) the pot the holder
	// keeps for the group. These are two separate things — the holder card is about the shared
	// fund only, never the holder's personal expenses.
	const holderName = nameOf(holderId || '');
	const myNet = netOf(currentMemberId || '', balances.find((b) => b.memberId === currentMemberId)?.balance ?? 0);

	function markPaid(transfer: Transfer) {
		const txn: Transaction = {
			id: generateId(),
			type: 'transfer',
			date: new Date(),
			createdAt: new Date(),
			description: 'Settle up',
			total: transfer.amount,
			paidBy: { [transfer.fromId]: transfer.amount },
			paidFor: { [transfer.toId]: transfer.amount },
		};
		updateGroup({ ...group, transactions: [...(group.transactions || []), txn] });
	}

	function removeTransaction(txn: Transaction) {
		updateGroup({ ...group, transactions: (group.transactions || []).filter((tx) => tx.id !== txn.id) });
	}

	if (!group.members || group.members.length === 0) {
		return (
			<Card className="mx-auto max-w-md text-center">
				<CardContent className="text-muted-foreground py-10">{t('NO_TRANSACTIONS_FOUND')}</CardContent>
			</Card>
		);
	}

	return (
		<div className="space-y-6">
			{(() => {
				const mySettled = Math.abs(myNet) < SETTLED_EPS;
				const myPositive = myNet > 0;
				return (
					<div className={cn('grid grid-cols-1 gap-4', hasPool && 'md:grid-cols-2')}>
						<Card className={cn('border-0', mySettled ? 'bg-muted' : myPositive ? 'bg-emerald-600' : 'bg-amber-600')}>
							<CardContent
								className={cn(
									'flex flex-1 flex-col items-center justify-center text-center',
									mySettled ? 'text-muted-foreground' : 'text-white',
								)}
							>
								{currentMember?.name && <p className="text-sm font-semibold opacity-90">{currentMember.name}</p>}
								<p className="mt-0.5 text-xs font-semibold tracking-[0.15em] uppercase opacity-90">
									{mySettled ? t('YOU_SETTLED') : t(myPositive ? 'YOU_GET_BACK' : 'YOU_OWE')}
								</p>
								<p className="tnum mt-1 text-4xl font-bold">{formatMoney(Math.abs(myNet), i18n.language)}</p>
							</CardContent>
						</Card>

						{hasPool && (
							<Card>
								<CardContent className="py-5">
									<div className="flex items-start justify-between gap-3">
										<div className="flex min-w-0 items-start gap-3">
											<Avatar name={holderName} className="size-9 shrink-0 text-xs" />
											<div className="min-w-0">
												<p className="text-sm font-semibold">{t('HOLDER_HOLDS_CASH', { name: holderName })}</p>
												<p className="text-muted-foreground text-xs">{t('HOLDER_HOLDS_SUB')}</p>
											</div>
										</div>
										<div className="shrink-0 text-right">
											<p className="text-muted-foreground text-[10px] font-semibold tracking-wider uppercase">
												{t('POT_BALANCE')}
											</p>
											<p className="tnum text-2xl font-bold">{formatMoney(heldPool, i18n.language)}</p>
										</div>
									</div>
									<details className="group border-border/60 mt-3 border-t pt-3">
										<summary className="text-muted-foreground hover:text-foreground flex cursor-pointer list-none items-center gap-1 text-xs">
											<ChevronDown className="size-3.5 transition-transform group-open:rotate-180" />
											{t('SEE_DEPOSITS')}
										</summary>
										<dl className="tnum text-muted-foreground mt-3 space-y-1.5 text-xs">
											{Object.entries(deposited).map(([id, amount]) => (
												<div key={id} className="flex justify-between">
													<dt>{nameOf(id)}</dt>
													<dd>{formatMoney(amount, i18n.language)}</dd>
												</div>
											))}
											<div className="border-border/60 text-foreground flex justify-between border-t pt-1.5 font-semibold">
												<dt>{t('TOTAL')}</dt>
												<dd>{formatMoney(heldPool, i18n.language)}</dd>
											</div>
										</dl>
									</details>
								</CardContent>
							</Card>
						)}
					</div>
				);
			})()}

			<section className="space-y-3">
				<h2 className="font-sans text-xl font-semibold tracking-tight">{t('BALANCES')}</h2>
				<div className="grid grid-cols-2 gap-3 sm:grid-cols-3 md:grid-cols-4 xl:grid-cols-5">
					{balances.map((b) => {
						const isHolder = b.memberId === holderId;
						// The holder settles on their balance offset by the pool they hold; the breakdown
						// below splits it into own expenses vs the group pot. Others use their raw balance.
						const amount = netOf(b.memberId, b.balance);
						const settled = Math.abs(amount) < SETTLED_EPS;
						const positive = amount > 0;
						const breakdown = isHolder && hasPool; // holder-with-pot gets the left-aligned detail layout
						return (
							<Card key={b.memberId} className={cn('min-w-0 gap-0', breakdown ? 'col-span-2 py-3' : 'py-4')}>
								<CardContent
									className={cn(
										'px-4',
										breakdown
											? 'space-y-1.5'
											: 'flex flex-1 flex-col items-center justify-center space-y-1 text-center',
									)}
								>
									<div className={cn('flex items-center gap-2', !breakdown && 'justify-center')}>
										<Avatar name={b.name} className="size-6 shrink-0 text-[10px]" />
										<span className="min-w-0 truncate text-sm font-medium">{b.name}</span>
										{breakdown && <Badge variant="muted">{t('HOLDER')}</Badge>}
									</div>
									<div
										className={cn('flex gap-2', breakdown ? 'items-baseline justify-between' : 'flex-col items-center')}
									>
										<p className="text-muted-foreground text-[10px] font-semibold tracking-wider uppercase">
											{settled ? t('SETTLED') : t(positive ? 'GETS_BACK' : 'OWES')}
										</p>
										<p
											className={cn(
												'tnum font-bold',
												breakdown ? 'text-lg' : 'text-lg sm:text-2xl',
												settled ? 'text-muted-foreground' : settleAmount(positive),
											)}
										>
											{settled
												? formatMoney(0, i18n.language)
												: `${positive ? '+' : '−'}${formatMoney(Math.abs(amount), i18n.language)}`}
										</p>
									</div>
									{isHolder && hasPool && (
										<dl className="border-border/60 tnum text-muted-foreground space-y-0.5 border-t pt-2 text-xs">
											<div className="flex justify-between">
												<dt>{t('FROM_EXPENSES')}</dt>
												<dd>{formatMoney(b.balance, i18n.language)}</dd>
											</div>
											<div className="flex justify-between">
												<dt>{t('FROM_POT')}</dt>
												<dd>−{formatMoney(heldPool, i18n.language)}</dd>
											</div>
										</dl>
									)}
								</CardContent>
							</Card>
						);
					})}
				</div>
			</section>

			<div className="grid grid-cols-1 gap-6 md:grid-cols-2">
				<Card>
					<CardHeader>
						<CardTitle>{t('TRANSFERS')}</CardTitle>
					</CardHeader>
					<CardContent>
						{transfers.length === 0 ? (
							<div className="flex flex-col items-center gap-3 py-10 text-center">
								<span className="bg-muted text-muted-foreground flex size-14 items-center justify-center rounded-full">
									<ArrowLeftRight className="size-7" />
								</span>
								<p className="text-muted-foreground">{t('EVERYONE_IS_SETTLED_UP')}</p>
							</div>
						) : (
							<ul className="space-y-2">
								{transfers.map((tr, i) => (
									<li
										key={`${tr.fromId}-${tr.toId}-${i}`}
										className="border-border/60 flex items-center gap-2 rounded-lg border px-3 py-2"
									>
										<span className="min-w-0 truncate text-sm font-semibold">{tr.fromName}</span>
										<ArrowRight className="text-muted-foreground size-4 shrink-0" />
										<span className="min-w-0 truncate text-sm font-semibold">{tr.toName}</span>
										<span className="tnum text-primary ml-auto shrink-0 font-semibold">
											{formatMoney(tr.amount, i18n.language)}
										</span>
										<Button
											type="button"
											size="sm"
											variant="outline"
											className="ml-1 shrink-0"
											onClick={() => markPaid(tr)}
										>
											<Check /> {t('MARK_PAID')}
										</Button>
									</li>
								))}
							</ul>
						)}
					</CardContent>
				</Card>

				<Card>
					<CardHeader className="flex-row items-center justify-between gap-4 space-y-0">
						<CardTitle>{t('TOP_UPS')}</CardTitle>
						<Button asChild size="sm">
							<Link to={`/events/${groupId}/topup`}>
								<PiggyBank /> {t('ADD_TOPUP')}
							</Link>
						</Button>
					</CardHeader>
					<CardContent className="space-y-4">
						{/* Amounts first (when any), then the "how it works" note always at the end. */}
						{recordedTopups.length > 0 && (
							<ul className="space-y-2">
								{recordedTopups.map((txn) => {
									const memberId = Object.keys(txn.paidBy)[0] || '';
									return (
										<UndoRow key={txn.id} amount={txn.total} onUndo={() => removeTransaction(txn)}>
											<PiggyBank className="text-primary size-4 shrink-0" />
											<span className="min-w-0 truncate text-sm font-medium">{nameOf(memberId)}</span>
										</UndoRow>
									);
								})}
							</ul>
						)}
						<div className="bg-secondary/15 flex items-start gap-3 rounded-lg p-4">
							<Info className="text-secondary-foreground/70 mt-0.5 size-4 shrink-0" />
							<div className="space-y-1">
								<p className="text-sm font-semibold">{t('HOW_IT_WORKS')}</p>
								<p className="text-muted-foreground text-sm">{t('TOPUP_EXPLAINER')}</p>
							</div>
						</div>
					</CardContent>
				</Card>
			</div>

			{recordedTransfers.length > 0 && (
				<Card>
					<CardHeader>
						<CardTitle>{t('RECORDED_PAYMENTS')}</CardTitle>
					</CardHeader>
					<CardContent>
						<ul className="space-y-2">
							{recordedTransfers.map((txn) => {
								const fromId = Object.keys(txn.paidBy)[0] || '';
								const toId = Object.keys(txn.paidFor)[0] || '';
								return (
									<UndoRow key={txn.id} amount={txn.total} onUndo={() => removeTransaction(txn)}>
										<span className="min-w-0 truncate text-sm font-medium">{nameOf(fromId)}</span>
										<ArrowRight className="text-muted-foreground size-4 shrink-0" />
										<span className="min-w-0 truncate text-sm font-medium">{nameOf(toId)}</span>
									</UndoRow>
								);
							})}
						</ul>
					</CardContent>
				</Card>
			)}
		</div>
	);
}
