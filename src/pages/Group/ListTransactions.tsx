import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Link, useParams, useNavigate } from 'react-router-dom';
import { Pencil, Plus, ReceiptText, ArrowUp, ArrowDown, TriangleAlert } from 'lucide-react';

import { useGroupContext } from '../../context/GroupContext';
import { formatMoney } from '../../utils/money';
import { isTransactionBalanced } from '../../utils/transaction';
import type { Transaction } from '../../types';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';

export function GroupListTransactions() {
	type SortKey = 'date' | 'description' | 'total';
	const { t, i18n } = useTranslation();
	const { groupId } = useParams();
	const navigate = useNavigate();
	const { data: group } = useGroupContext();
	const [sort, setSort] = useState<{ key: SortKey; dir: 'asc' | 'desc' }>({ key: 'date', dir: 'desc' });

	function toggleSort(key: SortKey) {
		// Click a new column → sensible default (text asc, date/number desc); same column → flip.
		setSort((s) =>
			s.key === key
				? { key, dir: s.dir === 'asc' ? 'desc' : 'asc' }
				: { key, dir: key === 'description' ? 'asc' : 'desc' },
		);
	}

	const locale = i18n.language.startsWith('pt') ? 'pt-BR' : 'en-US';
	const formatDate = (date: Transaction['date']) => (date ? new Date(date).toLocaleDateString(locale) : '—');

	// Mobile: a four-column table doesn't fit a phone, so the same rows render as a
	// tappable list — description on top, date underneath, amount on the right.
	function renderTransactionItem(transaction: Transaction) {
		const { id, total, date, description } = transaction;
		const invalid = !isTransactionBalanced(total, transaction.paidBy, transaction.paidFor);
		return (
			<li key={id}>
				<Link
					to={`/events/${groupId}/transactions/${id}`}
					className="hover:bg-muted/40 flex items-center gap-3 px-1 py-3"
				>
					<span className="bg-muted text-muted-foreground flex size-9 shrink-0 items-center justify-center rounded-full">
						<ReceiptText className="size-4" />
					</span>
					<span className="min-w-0 flex-1">
						<span className="flex items-center gap-1.5 font-medium">
							{invalid && (
								<span title={t('TX_INVALID')} aria-label={t('TX_INVALID')} className="text-amber-500">
									<TriangleAlert className="size-4 shrink-0" />
								</span>
							)}
							<span className="truncate">{description}</span>
						</span>
						<span className="text-muted-foreground tnum block text-xs">{formatDate(date)}</span>
					</span>
					<span className="tnum shrink-0 font-semibold">{formatMoney(total, i18n.language)}</span>
				</Link>
			</li>
		);
	}

	function renderTransaction(transaction: Transaction) {
		const { id, total, date, description } = transaction;
		const invalid = !isTransactionBalanced(total, transaction.paidBy, transaction.paidFor);
		return (
			<TableRow key={id} className="cursor-pointer" onClick={() => navigate(`/events/${groupId}/transactions/${id}`)}>
				<TableCell className="text-muted-foreground tnum">{formatDate(date)}</TableCell>
				<TableCell className="font-medium">
					<span className="inline-flex items-center gap-1.5">
						{invalid && (
							<span title={t('TX_INVALID')} aria-label={t('TX_INVALID')} className="text-amber-500">
								<TriangleAlert className="size-4 shrink-0" />
							</span>
						)}
						{description}
					</span>
				</TableCell>
				<TableCell className="tnum text-right font-semibold">{formatMoney(total, i18n.language)}</TableCell>
				<TableCell className="w-12 text-right">
					<Button
						type="button"
						variant="ghost"
						size="icon"
						className="text-muted-foreground hover:text-primary size-8"
						onClick={() => navigate(`/events/${groupId}/transactions/${id}`)}
						aria-label={`Edit ${description}`}
					>
						<Pencil className="size-4" />
					</Button>
				</TableCell>
			</TableRow>
		);
	}

	// Settle-up transfers and top-ups live on the Settle up page; the expenses list shows expenses only.
	const expenses = (group.transactions || []).filter((tx) => tx.type !== 'transfer' && tx.type !== 'topup');
	const hasTransactions = expenses.length > 0;

	const sorted = [...expenses].sort((a, b) => {
		const cmp =
			sort.key === 'date'
				? new Date(a.date).getTime() - new Date(b.date).getTime()
				: sort.key === 'total'
					? a.total - b.total
					: a.description.localeCompare(b.description);
		return sort.dir === 'asc' ? cmp : -cmp;
	});

	const SortHead = ({ col, label, align }: { col: SortKey; label: string; align?: 'right' }) => (
		<TableHead className={align === 'right' ? 'text-right' : undefined}>
			<button
				type="button"
				onClick={() => toggleSort(col)}
				className={`hover:text-foreground inline-flex items-center gap-1 ${align === 'right' ? 'flex-row-reverse' : ''}`}
			>
				{label}
				{sort.key === col &&
					(sort.dir === 'asc' ? <ArrowUp className="size-3.5" /> : <ArrowDown className="size-3.5" />)}
			</button>
		</TableHead>
	);

	return (
		<Card>
			<CardHeader className="flex-row items-center justify-between gap-4 space-y-0">
				<CardTitle>{t('TRANSACTIONS')}</CardTitle>
				{hasTransactions && (
					<Button asChild size="sm">
						<Link to={`/events/${groupId}/transactions/new`}>
							<Plus /> {t('ADD_TRANSACTION')}
						</Link>
					</Button>
				)}
			</CardHeader>
			<CardContent>
				{hasTransactions ? (
					<>
						<ul className="divide-border/60 divide-y sm:hidden">{sorted.map((tx) => renderTransactionItem(tx))}</ul>
						<div className="hidden sm:block">
							<Table>
								<TableHeader>
									<TableRow>
										<SortHead col="date" label={t('DATE')} />
										<SortHead col="description" label={t('DESCRIPTION')} />
										<SortHead col="total" label={t('TOTAL')} align="right" />
										<TableHead className="text-right">{t('EDIT')}</TableHead>
									</TableRow>
								</TableHeader>
								<TableBody>{sorted.map((tx) => renderTransaction(tx))}</TableBody>
							</Table>
						</div>
					</>
				) : (
					<div className="flex flex-col items-center gap-4 py-12 text-center">
						<span className="bg-muted text-muted-foreground flex size-14 items-center justify-center rounded-full">
							<ReceiptText className="size-7" />
						</span>
						<p className="text-muted-foreground">{t('NO_TRANSACTIONS_FOUND')}</p>
						<Button asChild>
							<Link to={`/events/${groupId}/transactions/new`}>
								<Plus /> {t('ADD_TRANSACTION')}
							</Link>
						</Button>
					</div>
				)}
			</CardContent>
		</Card>
	);
}
