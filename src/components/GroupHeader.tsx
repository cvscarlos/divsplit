import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Link, useParams } from 'react-router-dom';
import { Settings2, Receipt, History, ArrowLeftRight, Share2, Pencil, Plus } from 'lucide-react';

import { useGroupContext } from '../context/GroupContext';
import { ShareDialog } from './ShareDialog';
import { Button } from '@/components/ui/button';
import { cn } from '@/lib/utils';

export function GroupHeader() {
	const { data: group, currentMember, clearIdentity } = useGroupContext();
	const { t } = useTranslation();
	const { groupId, section } = useParams();
	const [sharing, setSharing] = useState(false);
	const shareUrl = `${window.location.origin}/group/${groupId}`;

	const tabs = [
		{ key: 'transactions', label: t('TRANSACTIONS'), icon: Receipt },
		{ key: 'settlement', label: t('SETTLE_UP'), icon: ArrowLeftRight },
		{ key: 'config', label: t('CONFIG'), icon: Settings2 },
		{ key: 'history', label: t('HISTORY'), icon: History },
	];

	return (
		<div className="mb-9">
			<p className="text-muted-foreground text-center text-xs font-semibold tracking-[0.2em] uppercase">{t('EVENT')}</p>
			<h1 className="mt-1.5 flex items-center justify-center gap-2 text-center font-sans text-4xl font-semibold tracking-tight sm:text-5xl">
				{group.config?.name || t('UNTITLED_EVENT')}
				{/* Renaming is a settings thing, but nobody looks for it there — offer it on the name. */}
				{section !== 'config' && (
					<Link
						to={`/group/${groupId}/config`}
						aria-label={t('EDIT_EVENT')}
						title={t('EDIT_EVENT')}
						className="text-muted-foreground hover:text-primary transition-colors"
					>
						<Pencil className="size-5" />
					</Link>
				)}
			</h1>

			{currentMember && (
				<p className="text-muted-foreground mt-2 text-center text-xs">
					{t('YOU')}: <span className="text-foreground font-medium">{currentMember.name}</span> ·{' '}
					<button type="button" onClick={clearIdentity} className="hover:text-foreground underline">
						{t('CHANGE')}
					</button>
				</p>
			)}

			<div className="mt-3 flex flex-wrap justify-center gap-2">
				<Button variant="outline" size="sm" onClick={() => setSharing(true)}>
					<Share2 className="size-4" /> {t('SHARE')}
				</Button>
				{/* On a phone the settings form is long and the bottom dock scrolls out of sight,
				    so the way back to the actual work stays at the top. */}
				{section === 'config' && (
					<>
						<Button asChild variant="outline" size="sm">
							<Link to={`/group/${groupId}/transactions`}>
								<Receipt className="size-4" /> {t('TRANSACTIONS')}
							</Link>
						</Button>
						<Button asChild size="sm">
							<Link to={`/group/${groupId}/transactions/new`}>
								<Plus className="size-4" /> {t('ADD_TRANSACTION')}
							</Link>
						</Button>
					</>
				)}
			</div>

			{sharing && <ShareDialog url={shareUrl} onClose={() => setSharing(false)} />}

			{/* Desktop: centered pill nav. */}
			<nav className="mt-6 hidden justify-center sm:flex">
				<div className="bg-muted inline-flex gap-1 rounded-full p-1">
					{tabs.map((tab) => {
						const active = section === tab.key;
						const Icon = tab.icon;
						return (
							<Link
								key={tab.key}
								to={`/group/${groupId}/${tab.key}`}
								aria-current={active ? 'page' : undefined}
								className={cn(
									'inline-flex items-center gap-2 rounded-full px-4 py-2 text-sm font-semibold transition-colors',
									active ? 'bg-background text-foreground shadow-sm' : 'text-muted-foreground hover:text-foreground',
								)}
							>
								<Icon className="size-4" />
								{tab.label}
							</Link>
						);
					})}
				</div>
			</nav>

			{/* Mobile: fixed bottom dock, like a native app tab bar. */}
			<nav className="border-border/70 bg-background/90 fixed inset-x-0 bottom-0 z-40 flex border-t pb-[env(safe-area-inset-bottom)] backdrop-blur-md sm:hidden">
				{tabs.map((tab) => {
					const active = section === tab.key;
					const Icon = tab.icon;
					return (
						<Link
							key={tab.key}
							to={`/group/${groupId}/${tab.key}`}
							aria-current={active ? 'page' : undefined}
							className={cn(
								'flex flex-1 flex-col items-center gap-1 py-2.5 text-[10px] font-medium transition-colors',
								active ? 'text-primary' : 'text-muted-foreground',
							)}
						>
							<Icon className="size-5" />
							{tab.label}
						</Link>
					);
				})}
			</nav>
		</div>
	);
}
