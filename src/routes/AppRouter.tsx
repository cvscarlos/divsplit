import { BrowserRouter, Navigate, Route, Routes, useLocation, useParams } from 'react-router-dom';
import type { ReactNode } from 'react';

import HomePage from '../pages/HomePage';
import EventsPage from '../pages/EventsPage';
import { PrivacyPage, TermsPage } from '../pages/Legal';
import Header from '../components/Header';
import { GroupPageWrapper } from '../components/GroupPageWrapper';
import { NotFound } from '../pages/NotFound';

// Inner app pages stay in a centered, padded column; the landing is full-bleed.
const Boxed = ({ children }: { children: ReactNode }) => (
	<main className="mx-auto max-w-5xl px-4 py-8 sm:px-6 sm:py-12">{children}</main>
);

/**
 * Funnels the other spellings of the event space into `/events/…`, carrying the whole tail
 * over unchanged: `/group/:id` is where events used to live and those links were shared by
 * hand, and `/event/:id` is the singular anyone would type from memory.
 */
const EventsRedirect = () => {
	const rest = useParams()['*'] ?? '';
	const { search, hash } = useLocation();
	return <Navigate to={`/events${rest ? `/${rest}` : ''}${search}${hash}`} replace />;
};

const AppRouter = () => {
	return (
		<BrowserRouter>
			<Header />
			<Routes>
				<Route path="/" element={<HomePage />} />
				<Route path="/events" element={<EventsPage />} />
				<Route
					path="/privacy"
					element={
						<Boxed>
							<PrivacyPage />
						</Boxed>
					}
				/>
				<Route
					path="/terms"
					element={
						<Boxed>
							<TermsPage />
						</Boxed>
					}
				/>
				{/* Short share link → land on the transactions tab. */}
				<Route path="/events/:groupId" element={<Navigate to="transactions" replace />} />
				<Route
					path="/events/:groupId/:section/:sectionItem?"
					element={
						<Boxed>
							<GroupPageWrapper />
						</Boxed>
					}
				/>
				<Route path="/group/*" element={<EventsRedirect />} />
				<Route path="/event/*" element={<EventsRedirect />} />
				<Route
					path="*"
					element={
						<Boxed>
							<NotFound />
						</Boxed>
					}
				/>
			</Routes>
		</BrowserRouter>
	);
};

export default AppRouter;
