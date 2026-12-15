import { shell, type BrowserWindow, type WebContents } from 'electron';
import { classifyWindowOpen, createModifiedClickWatch, isBlank, isPopupRequested, isReturnToService } from './links.ts';
import { followColorScheme } from './theme.ts';
import { attachPageMenu } from './menus.ts';

const AUXILIARY_WINDOW_OPTIONS = { width: 1100, height: 780, autoHideMenuBar: true };
const BLANK_WINDOW_WRITTEN_CHECK_MS = 1000;

const openingServiceOfWindow = new WeakMap<WebContents, WebContents>();

export const serviceContentsOf = (contents: WebContents) => openingServiceOfWindow.get(contents) ?? contents;

function showOnceWrittenIntoOrNavigated(window: BrowserWindow): void {
	let shown = false;
	const show = () => {
		if ( shown || window.isDestroyed() ) return;
		shown = true;
		window.show();
	};
	setTimeout(() => {
		if ( shown || window.isDestroyed() ) return;
		window.webContents.executeJavaScript('!!document.body && document.body.childElementCount > 0')
			.then(written => { if ( written ) show(); })
			.catch(() => {});
	}, BLANK_WINDOW_WRITTEN_CHECK_MS);
	window.webContents.on('did-start-navigation', event => {
		if ( event.isMainFrame && !isBlank(event.url) ) show();
	});
}

function handBackSignIns(window: BrowserWindow, serviceContents: WebContents, serviceAddress: () => string, openedWith: string): void {
	let currentUrl = openedWith;
	window.webContents.on('did-navigate', (event, url) => { currentUrl = url; });
	const returnToService = (event: Electron.Event, url: string) => {
		if ( serviceContents.isDestroyed() ) return;
		if ( !isReturnToService([serviceContents.getURL(), serviceAddress()], currentUrl, url) ) return;
		event.preventDefault();
		serviceContents.loadURL(url);
		window.close();
	};
	window.webContents.on('will-navigate', (event) => returnToService(event, event.url));
	window.webContents.on('will-redirect', (event) => returnToService(event, event.url));
}

const windowsHandedToAService = new WeakSet<BrowserWindow>();

function handOverOnReachingAService(window: BrowserWindow, openInOwningService: (url: string) => boolean): void {
	const handOver = (event: Electron.Event, url: string, isMainFrame: boolean) => {
		if ( !isMainFrame || !openInOwningService(url) ) return;
		windowsHandedToAService.add(window);
		event.preventDefault();
		window.close();
	};
	window.webContents.on('will-navigate', event => handOver(event, event.url, event.isMainFrame));
	window.webContents.on('will-redirect', event => handOver(event, event.url, event.isMainFrame));
}

function showOnceItHasAPageOrStopsLoading(window: BrowserWindow): void {
	const show = () => { if ( !window.isDestroyed() && !window.isVisible() && !windowsHandedToAService.has(window) ) window.show(); };
	window.webContents.once('did-navigate', show);
	window.webContents.once('did-stop-loading', show);
}

export function keepLinksInTheApp(contents: WebContents, serviceContents: WebContents, serviceAddress: () => string, openInOwningService: (url: string) => boolean): void {
	const popupFlagsInOpenOrder: boolean[] = [];
	const clicks = createModifiedClickWatch(process.platform);
	contents.on('before-input-event', (event, input) => clicks.keyboard(input));
	contents.on('blur', () => clicks.focusLost());
	contents.on('input-event', (event, input) => {
		if ( input.type === 'mouseDown' ) clicks.mouseDown((input as Electron.MouseInputEvent).button ?? 'left');
	});

	contents.setWindowOpenHandler(({ url, features, disposition }) => {
		const kind = classifyWindowOpen(url, features, disposition, clicks.takeModifiedClick());
		if ( kind === 'window' && openInOwningService(url) ) return { action: 'deny' };
		const openedAsPopup = kind === 'popup' || (kind === 'blank' && isPopupRequested(features));
		if ( kind === 'blank' || kind === 'popup' || kind === 'window' ) popupFlagsInOpenOrder.push(openedAsPopup);
		switch ( kind ) {
			case 'blank':
				// Meet's "Open in new window" fills a sized blank window without navigating, so that one is shown at once
				return openedAsPopup ? { action: 'allow' } : { action: 'allow', overrideBrowserWindowOptions: { show: false } };
			case 'popup':
				return { action: 'allow' };
			case 'window':
				return { action: 'allow', overrideBrowserWindowOptions: { ...AUXILIARY_WINDOW_OPTIONS, show: false } };
			case 'browser':
			case 'external':
				shell.openExternal(url);
				return { action: 'deny' };
			default:
				return { action: 'deny' };
		}
	});

	contents.on('did-create-window', (window, details) => {
		window.center();
		const openedAsPopup = popupFlagsInOpenOrder.shift() ?? false;
		openingServiceOfWindow.set(window.webContents, serviceContents);
		attachPageMenu(window.webContents);
		followColorScheme(window.webContents);
		keepLinksInTheApp(window.webContents, serviceContents, serviceAddress, openInOwningService);
		if ( !openedAsPopup ) {
			handBackSignIns(window, serviceContents, serviceAddress, details.url);
			handOverOnReachingAService(window, openInOwningService);
		}
		const isHidden = details.options.show === false;
		if ( isHidden && isBlank(details.url) ) showOnceWrittenIntoOrNavigated(window);
		else if ( isHidden ) showOnceItHasAPageOrStopsLoading(window);
	});
}
