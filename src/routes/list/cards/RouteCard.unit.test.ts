import nodePath from "node:path";
import { RouteCard } from "./RouteCard";
import * as RouteListModule from "../service";
import { Inject } from "../../../base/decorators";
import { getBindings } from "../../../api";
import { Route } from "../../base/model/route";
import { RouteInfo } from "../../base/types";
import { usePreviewStore } from "../../previews/store";
import { Observer } from "../../../base/types/observer";
import { useUserSettings } from "../../../settings";

describe('RouteCard.videoExists', () => {

    const existsFile = jest.fn();

    beforeEach(() => {
        existsFile.mockReset();
        getBindings().fs = { existsFile } as any;
    });

    const createCard = (info: RouteInfo) => new RouteCard(new Route(info));

    test('returns false when the route has no video', async () => {
        const card = createCard({ hasVideo: false });
        expect(await card.videoExists()).toBe(false);
        expect(existsFile).not.toHaveBeenCalled();
    });

    test('a well-formed video:/// URL resolves to the correct absolute path', async () => {
        existsFile.mockResolvedValue(true);
        const card = createCard({ hasVideo: true, videoUrl: 'video:///mnt/nas/data/videos/route.mp4' });

        const exists = await card.videoExists();

        expect(existsFile).toHaveBeenCalledWith('/mnt/nas/data/videos/route.mp4');
        expect(exists).toBe(true);
    });

    test('a malformed video://// URL (extra leading slash) still resolves to the correct absolute path', async () => {
        existsFile.mockResolvedValue(true);
        const card = createCard({ hasVideo: true, videoUrl: 'video:////mnt/nas/data/videos/route.mp4' });

        const exists = await card.videoExists();

        expect(existsFile).toHaveBeenCalledWith('/mnt/nas/data/videos/route.mp4');
        expect(exists).toBe(true);
    });

    test('a well-formed video:/// URL with a Windows drive-letter path resolves without a stray leading slash', async () => {
        existsFile.mockResolvedValue(true);
        const card = createCard({ hasVideo: true, videoUrl: 'video:///C:\\Users\\klaus\\Videos\\Neuer Ordner\\ValGardena.mp4' });

        const exists = await card.videoExists();

        expect(existsFile).toHaveBeenCalledWith('C:\\Users\\klaus\\Videos\\Neuer Ordner\\ValGardena.mp4');
        expect(exists).toBe(true);
    });

    test('a well-formed file:/// URL resolves to the correct absolute path', async () => {
        existsFile.mockResolvedValue(true);
        const card = createCard({ hasVideo: true, videoUrl: 'file:///mnt/nas/data/videos/route.mp4' });

        const exists = await card.videoExists();

        expect(existsFile).toHaveBeenCalledWith('/mnt/nas/data/videos/route.mp4');
        expect(exists).toBe(true);
    });

    test('a malformed file://// URL (extra leading slash) still resolves to the correct absolute path', async () => {
        existsFile.mockResolvedValue(true);
        const card = createCard({ hasVideo: true, videoUrl: 'file:////mnt/nas/data/videos/route.mp4' });

        const exists = await card.videoExists();

        expect(existsFile).toHaveBeenCalledWith('/mnt/nas/data/videos/route.mp4');
        expect(exists).toBe(true);
    });

    test('returns false when the resolved local file does not exist', async () => {
        existsFile.mockResolvedValue(false);
        const card = createCard({ hasVideo: true, videoUrl: 'video:///mnt/nas/data/videos/missing.mp4' });

        expect(await card.videoExists()).toBe(false);
    });

    test('remote video URLs are treated as existing without a file check', async () => {
        const card = createCard({ hasVideo: true, videoUrl: 'https://example.com/video.mp4' });

        expect(await card.videoExists()).toBe(true);
        expect(existsFile).not.toHaveBeenCalled();
    });

    describe('percent-encoded URLs', () => {

        // the file system only knows the real path
        const onDisk = (...paths: string[]) => existsFile.mockImplementation(async (p: string) => paths.includes(p));

        test.each([
            ['file:///mnt/nas/videos/tacx/AT_Hochb%C3%A4rneck-1.avi', '/mnt/nas/videos/tacx/AT_Hochbärneck-1.avi'],
            ['video:///mnt/nas/videos/tacx/AT_Hochb%C3%A4rneck-1.avi', '/mnt/nas/videos/tacx/AT_Hochbärneck-1.avi'],
            ['file:///mnt/nas/videos/My%20Routes/route.mp4', '/mnt/nas/videos/My Routes/route.mp4'],
            ['video:///C:\\Users\\klaus\\Neuer%20Ordner\\route.mp4', 'C:\\Users\\klaus\\Neuer Ordner\\route.mp4'],
        ])('%s is checked as the decoded path', async (videoUrl, realPath) => {
            onDisk(realPath);
            const card = createCard({ hasVideo: true, videoUrl });

            expect(await card.videoExists()).toBe(true);
            expect(existsFile).toHaveBeenCalledWith(realPath);
        });

        test.each([
            ['file:///P:%5CMultimedia%5CFiets%5Caround%20the%20moldau%5Cpraag1.mp4', 'P:\\Multimedia\\Fiets\\around the moldau\\praag1.mp4'],
            ['video:///P:%5CMultimedia%5Cpraag1.mp4', 'P:\\Multimedia\\praag1.mp4'],
            ['file:///C:/Users/klaus/Neuer%20Ordner/route.mp4', 'C:/Users/klaus/Neuer Ordner/route.mp4'],
        ])('%s (Windows path with encoded separators) is checked without a leading slash', async (videoUrl, realPath) => {
            onDisk(realPath);
            const card = createCard({ hasVideo: true, videoUrl });

            expect(await card.videoExists()).toBe(true);
            expect(existsFile).toHaveBeenCalledWith(realPath);
        });

        test('a URL that is already decoded is still found', async () => {
            onDisk('/mnt/nas/videos/Hochbärneck-1.avi');
            const card = createCard({ hasVideo: true, videoUrl: 'file:///mnt/nas/videos/Hochbärneck-1.avi' });

            expect(await card.videoExists()).toBe(true);
        });

        test('a decoded name that literally contains a percent sequence is found through the raw path', async () => {
            onDisk('/mnt/nas/videos/50%20off.mp4');
            const card = createCard({ hasVideo: true, videoUrl: 'file:///mnt/nas/videos/50%20off.mp4' });

            expect(await card.videoExists()).toBe(true);
            expect(existsFile).toHaveBeenCalledWith('/mnt/nas/videos/50 off.mp4');
            expect(existsFile).toHaveBeenCalledWith('/mnt/nas/videos/50%20off.mp4');
        });

        test('a malformed percent sequence does not throw and is checked as it is', async () => {
            onDisk('/mnt/nas/videos/100%.mp4');
            const card = createCard({ hasVideo: true, videoUrl: 'file:///mnt/nas/videos/100%.mp4' });

            expect(await card.videoExists()).toBe(true);
        });

        test('reports missing when neither spelling exists, after checking both', async () => {
            onDisk();
            const card = createCard({ hasVideo: true, videoUrl: 'file:///mnt/nas/videos/Hochb%C3%A4rneck-1.avi' });

            expect(await card.videoExists()).toBe(false);
            expect(existsFile).toHaveBeenCalledTimes(2);
        });
    });
});

describe('RouteCard.recoverDownloadState', () => {

    const existsFile = jest.fn();
    const remote = 'https://www.reallifevideo.eu/stream/DE_Arnbach.mp4';
    const local = 'video:///home/guido/Videos/Incyclist/DE_Arnbach.mp4';

    beforeEach(() => {
        existsFile.mockReset();
        getBindings().fs = { existsFile } as any;
    });

    // shape of a route whose completed download never made it into the persisted description
    const createCard = (info: Partial<RouteInfo> = {}, detailsUrl: string | undefined = local) => {
        const card = new RouteCard(new Route({
            id: 'arnbach', hasVideo: true, isLocal: false, requiresDownload: false,
            videoUrl: remote, originalVideoUrl: remote, downloadUrl: remote, ...info
        } as RouteInfo));
        card.getData().details = { video: { url: detailsUrl } } as any;
        jest.spyOn(card, 'save').mockResolvedValue();
        return card;
    };

    test('restores the download state when the details point to a file that exists', async () => {
        existsFile.mockResolvedValue(true);
        const card = createCard();

        expect(await card.recoverDownloadState()).toBe(true);

        const descr = card.getRouteDescription();
        expect(existsFile).toHaveBeenCalledWith('/home/guido/Videos/Incyclist/DE_Arnbach.mp4');
        expect(descr.isDownloaded).toBe(true);
        expect(descr.videoUrl).toBe(local);
        expect(descr.originalVideoUrl).toBe(remote);
        expect(card.save).toHaveBeenCalledTimes(1);
    });

    test('fills in the original video URL if it was not persisted either', async () => {
        existsFile.mockResolvedValue(true);
        const card = createCard({ originalVideoUrl: undefined, downloadUrl: undefined });

        await card.recoverDownloadState();

        const descr = card.getRouteDescription();
        expect(descr.originalVideoUrl).toBe(remote);
        expect(descr.downloadUrl).toBe(remote);
    });

    test('recovers on mobile, where the description already points to the local file', async () => {
        existsFile.mockResolvedValue(true);
        const mobileLocal = 'file:///data/user/0/com.incyclist/files/videos/DE_Arnbach.mp4';
        const card = createCard({ videoUrl: mobileLocal }, mobileLocal);

        expect(await card.recoverDownloadState()).toBe(true);

        const descr = card.getRouteDescription();
        expect(existsFile).toHaveBeenCalledWith('/data/user/0/com.incyclist/files/videos/DE_Arnbach.mp4');
        expect(descr.isDownloaded).toBe(true);
        expect(descr.videoUrl).toBe(mobileLocal);
    });

    test('does not take a video the user picked for the route for a download', async () => {
        existsFile.mockResolvedValue(true);
        const picked = 'video:///home/guido/Videos/my-own-recording.mp4';
        const card = createCard({ videoUrl: picked }, picked);

        expect(await card.recoverDownloadState()).toBe(false);
        expect(card.getRouteDescription().isDownloaded).toBeUndefined();
        expect(card.save).not.toHaveBeenCalled();
    });

    test('does nothing when the file is gone', async () => {
        existsFile.mockResolvedValue(false);
        const card = createCard();

        expect(await card.recoverDownloadState()).toBe(false);
        expect(card.getRouteDescription().isDownloaded).toBeUndefined();
        expect(card.getRouteDescription().videoUrl).toBe(remote);
        expect(card.save).not.toHaveBeenCalled();
    });

    test('does nothing when the details still point to the remote video', async () => {
        const card = createCard({}, remote);

        expect(await card.recoverDownloadState()).toBe(false);
        expect(existsFile).not.toHaveBeenCalled();
        expect(card.save).not.toHaveBeenCalled();
    });

    test('does nothing when the details are not loaded', async () => {
        const card = new RouteCard(new Route({ id: 'x', hasVideo: true, videoUrl: remote } as RouteInfo));

        expect(await card.recoverDownloadState()).toBe(false);
        expect(existsFile).not.toHaveBeenCalled();
    });

    test('leaves routes alone that already know they are downloaded', async () => {
        const card = createCard({ isDownloaded: true, videoUrl: local });

        expect(await card.recoverDownloadState()).toBe(false);
        expect(existsFile).not.toHaveBeenCalled();
    });

    test('leaves imported local routes alone', async () => {
        const card = createCard({ isLocal: true });

        expect(await card.recoverDownloadState()).toBe(false);
        expect(existsFile).not.toHaveBeenCalled();
    });

    test('leaves routes without video alone', async () => {
        const card = createCard({ hasVideo: false });

        expect(await card.recoverDownloadState()).toBe(false);
        expect(existsFile).not.toHaveBeenCalled();
    });
});

describe('RouteCard.updateStartPos', () => {

    const createCard = (info: RouteInfo = {}) => new RouteCard(new Route(info));

    const data = { startPos: { value: 0, unit: 'km' }, realityFactor: 1 } as any;

    test('does not throw and returns null when called with undefined (malformed UI input)', () => {
        const card = createCard();
        expect(() => card.updateStartPos(undefined as any, data)).not.toThrow();
        expect(card.updateStartPos(undefined as any, data)).toBeNull();
    });

    test('does not throw and returns null when called with null', () => {
        const card = createCard();
        expect(() => card.updateStartPos(null as any, data)).not.toThrow();
        expect(card.updateStartPos(null as any, data)).toBeNull();
    });

    test('still updates the start position when called with a plain number', () => {
        const card = createCard();
        const updated = card.updateStartPos(5, data);
        expect(updated?.startPos.value).toBe(5);
    });
});

describe('RouteCard.canStart', () => {

    const createCard = (info: RouteInfo) => new RouteCard(new Route(info));

    const downloadedVideo: RouteInfo = {
        hasVideo: true,
        isDownloaded: true,
        requiresDownload: true,
        videoUrl: 'video:///home/user/Videos/route.mp4'
    } as RouteInfo;

    describe('video already available on this device', () => {

        test('a downloaded video can be started while offline', () => {
            const card = createCard(downloadedVideo);
            expect(card.canStart({ isOnline: false } as any)).toBe(true);
        });

        test('a downloaded video can be started while online', () => {
            const card = createCard(downloadedVideo);
            expect(card.canStart({ isOnline: true } as any)).toBe(true);
        });

        test('a local (imported) video can be started while offline', () => {
            const card = createCard({
                hasVideo: true, isLocal: true, requiresDownload: false,
                videoUrl: 'video:///home/user/Videos/route.mp4'
            } as RouteInfo);
            expect(card.canStart({ isOnline: false } as any)).toBe(true);
        });
    });

    describe('video not (yet) available on this device', () => {

        test('a route still awaiting its download stays gated on connectivity', () => {
            const card = createCard({
                hasVideo: true, isDownloaded: false, requiresDownload: true,
                downloadUrl: 'https://example.com/route.mp4'
            } as RouteInfo);
            expect(card.canStart({ isOnline: false } as any)).toBe(false);
            expect(card.canStart({ isOnline: true } as any)).toBe(true);
        });

        test('a video still streamed over http stays gated on connectivity', () => {
            const card = createCard({
                hasVideo: true, isDownloaded: true, requiresDownload: false,
                videoUrl: 'https://example.com/route.mp4'
            } as RouteInfo);
            expect(card.canStart({ isOnline: false } as any)).toBe(false);
        });
    });

    describe('video available from a paired computer', () => {
        const awaitingDownload = {
            hasVideo: true, isDownloaded: false, requiresDownload: true,
            downloadUrl: 'https://example.com/route.mp4'
        } as RouteInfo;

        afterEach(() => { Inject('VideoResolver', null) });

        test('can be started while offline if a connected computer has it', () => {
            Inject('VideoResolver', { hasLinkSource: () => true });
            expect(createCard(awaitingDownload).canStart({ isOnline: false } as any)).toBe(true);
        });

        test('stays gated on connectivity if no connected computer has it', () => {
            Inject('VideoResolver', { hasLinkSource: () => false });
            expect(createCard(awaitingDownload).canStart({ isOnline: false } as any)).toBe(false);
        });

        test('a resolver that throws does not enable the route', () => {
            Inject('VideoResolver', { hasLinkSource: () => { throw new Error('x') } });
            expect(createCard(awaitingDownload).canStart({ isOnline: false } as any)).toBe(false);
        });
    });

    describe('GPX routes', () => {

        test('are blocked while offline, as no map can be rendered', () => {
            const card = createCard({ hasVideo: false } as RouteInfo);
            expect(card.canStart({ isOnline: false } as any)).toBe(false);
        });

        test('can be started while online', () => {
            const card = createCard({ hasVideo: false } as RouteInfo);
            expect(card.canStart({ isOnline: true } as any)).toBe(true);
        });
    });

    test('returns false when the card carries no route', () => {
        const card = new RouteCard(undefined as any);
        expect(card.canStart({ isOnline: true } as any)).toBe(false);
    });
});

describe('RouteCard.openSettings', () => {

    const createCard = (info: RouteInfo, details?: any) => {
        const card = new RouteCard(new Route(info));
        if (details)
            card.getData().details = details;
        return card;
    };

    const videoRouteAwaitingDetails: RouteInfo = { hasVideo: true } as RouteInfo;

    test('does not throw for a video route whose details have not been loaded yet', () => {
        const card = createCard(videoRouteAwaitingDetails);

        expect(card.getRouteData()).toBeUndefined();
        expect(() => card.openSettings()).not.toThrow();
    });

    test('reports that the details are not available yet', () => {
        const card = createCard(videoRouteAwaitingDetails);

        expect(card.openSettings().detailsAvailable).toBe(false);
    });

    test('does not claim the video is missing while the details are still unknown', () => {
        const card = createCard(videoRouteAwaitingDetails);

        const props = card.openSettings();

        expect(props.videoMissing).toBeFalsy();
        expect(props.canStart).toBe(false);
    });

    test('claims the video is missing once loaded details turn out to carry no video', () => {
        const card = createCard(videoRouteAwaitingDetails, { video: {} });

        const props = card.openSettings();

        expect(props.detailsAvailable).toBe(true);
        expect(props.videoMissing).toBe(true);
        expect(props.canStart).toBe(false);
    });

    test('reports the details as available for a GPX route once they are loaded', () => {
        const card = createCard({ hasVideo: false } as RouteInfo, { points: [] });

        expect(card.openSettings().detailsAvailable).toBe(true);
    });

});

describe('RouteCard.openSettings - MP4 next to an AVI video', () => {

    const existsFile = jest.fn()
    const readdir = jest.fn()
    let save: jest.SpyInstance

    beforeEach(() => {
        existsFile.mockResolvedValue(true)
        readdir.mockResolvedValue(['ride.rlv', 'Ride.AVI', 'ride.mp4'])
        getBindings().fs = { existsFile, readdir } as any
        getBindings().path = nodePath as any
        save = jest.spyOn(RouteCard.prototype, 'save').mockResolvedValue(undefined)
    })

    afterEach(() => {
        jest.restoreAllMocks()
        jest.resetAllMocks()
    })

    const avi = 'video:///videos/Ride.AVI'
    const aviDetails = (url = avi) => ({ video: { url, file: url, format: 'avi' }, points: [] })

    const createCard = (videoUrl = avi, details?: any) => {
        const card = new RouteCard(new Route({ id: 'r1', hasVideo: true, isLocal: true, videoUrl, videoFormat: 'avi' } as RouteInfo))
        if (details)
            card.setRouteData(details)
        return card
    }

    test('the route is switched to the MP4 and saved', async () => {
        const card = createCard(avi, aviDetails())

        const missing = await card.openSettings().videoMissing

        expect(missing).toBe(false)
        expect(readdir).toHaveBeenCalledWith('/videos')
        expect(card.getRouteDescription()).toMatchObject({ videoUrl: 'video:///videos/ride.mp4', videoFormat: 'mp4' })
        expect(card.getRouteData().video).toMatchObject({ url: 'video:///videos/ride.mp4', format: 'mp4' })
        expect(card.getRouteData().video.file).toBeUndefined()
        expect(save).toHaveBeenCalledTimes(1)
    })

    test('a percent-encoded url is looked up in the decoded folder and stays encoded', async () => {
        const url = 'file:///my%20videos/Ride.avi'
        const card = createCard(url, aviDetails(url))

        await card.openSettings().videoMissing

        expect(readdir).toHaveBeenCalledWith('/my videos')
        expect(card.getRouteDescription().videoUrl).toBe('file:///my%20videos/ride.mp4')
    })

    test('the MP4 is also used when the AVI itself is gone', async () => {
        readdir.mockResolvedValue(['ride.mp4'])
        existsFile.mockImplementation(async (path: string) => path.endsWith('.mp4'))
        const card = createCard(avi, aviDetails())

        expect(await card.openSettings().videoMissing).toBe(false)
    })

    test('details that are not loaded yet are loaded before the route is switched', async () => {
        const card = createCard()
        const getRouteDetails = jest.fn(async () => { card.setRouteData(aviDetails() as any) })
        jest.spyOn(RouteListModule, 'getRouteList').mockReturnValue({ getRouteDetails, getCard: jest.fn() } as any)

        await card.openSettings().videoMissing

        expect(getRouteDetails).toHaveBeenCalledWith('r1')
        expect(card.getRouteData().video.url).toBe('video:///videos/ride.mp4')
    })

    test('the route is not switched if its details cannot be loaded', async () => {
        const card = createCard()
        jest.spyOn(RouteListModule, 'getRouteList').mockReturnValue({ getRouteDetails: jest.fn(), getCard: jest.fn() } as any)

        await card.openSettings().videoMissing

        expect(card.getRouteDescription().videoUrl).toBe(avi)
        expect(save).not.toHaveBeenCalled()
    })

    test('the AVI is kept without an MP4', async () => {
        readdir.mockResolvedValue(['Ride.AVI', 'other.mp4'])
        const card = createCard(avi, aviDetails())

        expect(await card.openSettings().videoMissing).toBe(false)
        expect(card.getRouteDescription().videoUrl).toBe(avi)
        expect(save).not.toHaveBeenCalled()
    })

    test('a folder that cannot be listed keeps the AVI and still reports whether the video is there', async () => {
        readdir.mockRejectedValue(new Error('ENOENT'))
        existsFile.mockResolvedValue(false)
        const card = createCard(avi, aviDetails())

        expect(await card.openSettings().videoMissing).toBe(true)
        expect(card.getRouteDescription().videoUrl).toBe(avi)
    })

    test('no folder is listed for a video that is not an AVI', async () => {
        const url = 'file:///videos/ride.mp4'
        const card = createCard(url, { video: { url, format: 'mp4' }, points: [] })

        await card.openSettings().videoMissing

        expect(readdir).not.toHaveBeenCalled()
    })
})

describe('RouteCard preview handling', () => {

    const createCard = (info: RouteInfo) => new RouteCard(new Route(info));

    afterEach(() => {
        usePreviewStore().reset();
        delete getBindings().fileAccess;
        jest.clearAllMocks();
    });

    describe('previewMissing', () => {

        test('true for a video route without a preview - unchanged without the binding', () => {
            const card = createCard({ hasVideo: true } as RouteInfo);
            expect(card.previewMissing()).toBe(true);
        });

        test('false once the route has a preview', () => {
            const card = createCard({ hasVideo: true, previewUrl: 'file:///previews/route-1.png' } as RouteInfo);
            expect(card.previewMissing()).toBe(false);
        });

        test('false for a route without a video', () => {
            const card = createCard({ hasVideo: false } as RouteInfo);
            expect(card.previewMissing()).toBe(false);
        });

        test('false while a preview copy is still outstanding', () => {
            const card = createCard({
                hasVideo: true, previewSource: '/icloud/Videos/A/preview.png'
            } as RouteInfo);

            expect(card.previewMissing()).toBe(false);
        });
    });

    describe('deleteRoute', () => {

        test('releases the route preview copies', async () => {
            const card = createCard({ id: '1', hasVideo: true } as RouteInfo) as any;
            const release = jest.fn().mockResolvedValue(undefined);
            card.getRepo = () => ({ delete: jest.fn().mockResolvedValue(undefined) });
            card.injected = { PreviewStore: { release } };

            await card.deleteRoute();

            expect(release).toHaveBeenCalledWith('1');
        });

        test('without the binding the delete touches no file', async () => {
            const card = createCard({ id: '1', hasVideo: true } as RouteInfo) as any;
            const deleteFile = jest.fn();
            const readdir = jest.fn().mockResolvedValue(['route-1.png']);
            getBindings().fs = { deleteFile, readdir } as any;
            card.getRepo = () => ({ delete: jest.fn().mockResolvedValue(undefined) });

            await expect(card.deleteRoute()).resolves.toBeUndefined();

            expect(readdir).not.toHaveBeenCalled();
            expect(deleteFile).not.toHaveBeenCalled();
        });
    });

    describe('deleteDownload', () => {

        let videoDir: string | null;

        beforeEach(() => {
            jest.spyOn(useUserSettings(), 'get').mockImplementation((key: string, def?: any) => key === 'videos.directory' ? videoDir : def);
        });
        afterEach(() => { jest.restoreAllMocks(); });

        const setup = (videoUrl: string, dir: string | null, info: Partial<RouteInfo> = {}) => {
            videoDir = dir;
            const downloadUrl = `https://videos.example.com/${videoUrl.split(/[\\/]/).pop()}`;
            const card = createCard({ id: '1', hasVideo: true, videoUrl, downloadUrl, isDownloaded: true, ...info } as RouteInfo) as any;
            const unlink = jest.fn().mockResolvedValue(undefined);
            getBindings().fs = { unlink, existsFile: jest.fn().mockResolvedValue(true) } as any;
            card.resetDownload = jest.fn().mockResolvedValue(undefined);
            return { card, unlink };
        };

        test.each([
            ['file:///data/user/0/videos/a.mp4', '/data/user/0/videos', '/data/user/0/videos/a.mp4'],
            ['video:///Users/me/Movies/a.mp4', '/Users/me/Movies/', '/Users/me/Movies/a.mp4'],
            ['file:///data/My%20Videos/a.mp4', '/data/My Videos', '/data/My Videos/a.mp4'],
            ['file:///C:/Videos/a%20b.mp4', 'C:\\videos', 'C:/Videos/a b.mp4'],
            ['video:///E:\\Videos\\a.mp4', 'E:\\Videos', 'E:\\Videos\\a.mp4'],
        ])('POSIX and Windows files are deleted with the path the binding expects: %s', async (url, dir, path) => {
            const { card, unlink } = setup(url, dir);

            await card.deleteDownload();

            expect(unlink).toHaveBeenCalledWith(path);
            expect(card.resetDownload).toHaveBeenCalled();
        });

        test.each([
            ['a file outside of the download folder', 'file:///data/mine/a.mp4', '/data/videos', {}],
            ['a file in a sub folder of the download folder', 'file:///data/videos/mine/a.mp4', '/data/videos', {}],
            ['a file with another name than the download', 'file:///data/videos/mine.mp4', '/data/videos', { downloadUrl: 'https://videos.example.com/a.mp4' }],
            ['a route without a download source', 'file:///data/videos/a.mp4', '/data/videos', { downloadUrl: undefined }],
            ['no download folder', 'file:///data/videos/a.mp4', null, {}],
        ])('keeps %s', async (_name, url, dir, info) => {
            const { card, unlink } = setup(url, dir, info);

            await card.deleteDownload();

            expect(unlink).not.toHaveBeenCalled();
            expect(card.resetDownload).toHaveBeenCalled();
        });

        test('keeps a video that the user selected for a downloaded route', async () => {
            const { card, unlink } = setup('video:///data/videos/a.mp4', '/data/videos');
            card.getData().details = { video: {} };
            card.save = jest.fn().mockResolvedValue(undefined);

            await card.onVideoSelected({ ext: 'mp4', url: 'file:///data/mine/holiday.mp4' });
            await card.deleteDownload();

            expect(unlink).not.toHaveBeenCalled();
        });

        test('uses the download folder of the app on mobile', async () => {
            const { card, unlink } = setup('video:///app/videos/a.mp4', null);
            getBindings().appInfo = { getChannel: () => 'mobile' } as any;
            getBindings().downloadManager = { getVideoDir: () => '/app/videos' } as any;

            await card.deleteDownload();

            expect(unlink).toHaveBeenCalledWith('/app/videos/a.mp4');
            delete getBindings().appInfo;
            delete getBindings().downloadManager;
        });
    });

    describe('delete of a downloaded route in myRoutes', () => {

        afterEach(() => { jest.restoreAllMocks(); });

        test('removes the downloaded video file and resets the download', async () => {
            const url = 'file:///data/user/0/videos/a.mp4';
            const card = createCard({ id: '1', hasVideo: true, videoUrl: url, downloadUrl: 'https://videos.example.com/a.mp4', isDownloaded: true } as RouteInfo) as any;
            const unlink = jest.fn().mockResolvedValue(undefined);
            getBindings().fs = { unlink, existsFile: jest.fn().mockResolvedValue(true) } as any;
            jest.spyOn(useUserSettings(), 'get').mockReturnValue('/data/user/0/videos');
            card.list = { getId: () => 'myRoutes' };
            card.deleteFromUIList = jest.fn();
            card.resetDownload = jest.fn().mockResolvedValue(undefined);
            jest.spyOn(RouteListModule, 'getRouteList').mockReturnValue({ addCardAgain: jest.fn(), unselectCard: jest.fn() } as any);

            const result = await card.delete().wait();

            expect(result).toBe(true);
            expect(unlink).toHaveBeenCalledWith('/data/user/0/videos/a.mp4');
            expect(card.resetDownload).toHaveBeenCalled();
        });
    });

    describe('emitUpdate', () => {

        test('pushes the card\'s own display properties to its observer', () => {
            const card = createCard({ id: '1', title: 'Alpe du Zwift' } as RouteInfo);
            const listener = jest.fn();
            card.getDisplayProperties().observer.on('update', listener);

            card.emitUpdate();

            expect(listener).toHaveBeenCalledTimes(1);
            expect(listener.mock.calls[0][0]).toMatchObject({ id: '1', title: 'Alpe du Zwift' });
        });
    });

    describe('RouteCard.setVideoPill', () => {

        test('stores the pill as real card state, visible on the next getDisplayProperties()', () => {
            const card = createCard({ id: '1', title: 'Alpe du Zwift' } as RouteInfo);

            card.setVideoPill('in-icloud');

            expect((card.getDisplayProperties() as any).videoPill).toBe('in-icloud');
        });

        test('reports whether the value actually changed', () => {
            const card = createCard({ id: '1' } as RouteInfo);

            expect(card.setVideoPill('in-icloud')).toBe(true);
            expect(card.setVideoPill('in-icloud')).toBe(false);
            expect(card.setVideoPill('downloading')).toBe(true);
            expect(card.setVideoPill(undefined)).toBe(true);
        });

        // Regression: videoPill used to ride along only inside one emitUpdate() caller's payload
        // (RoutesPageService.onRouteVideoUpdate's now-removed `overrides` param), so any of this
        // card's other, unrelated emitUpdate() callers (e.g. a plain refresh after a re-import)
        // silently erased it for anyone listening on the card's observer. Now it's real card
        // state, so an unrelated plain emitUpdate() must keep reporting it.
        test('a pill set via setVideoPill survives an unrelated plain emitUpdate() call', () => {
            const card = createCard({ id: '1', title: 'Alpe du Zwift' } as RouteInfo);
            const listener = jest.fn();
            card.getDisplayProperties().observer.on('update', listener);

            card.setVideoPill('in-icloud');
            card.emitUpdate(); // e.g. an unrelated "route updated (library import)" refresh

            expect(listener.mock.calls[0][0]).toMatchObject({ id: '1', videoPill: 'in-icloud' });
        });
    });

    describe('RouteCard.setAvailabilityProps', () => {
        test('rides along with every snapshot and reports whether it changed', () => {
            const card = createCard({ id: '1', title: 'Alpe du Zwift' } as RouteInfo);
            const listener = jest.fn();
            card.getDisplayProperties().observer.on('update', listener);

            expect(card.setAvailabilityProps({ availability: 'fromLink', sourceLabel: 'Den PC' })).toBe(true);
            expect(card.setAvailabilityProps({ availability: 'fromLink', sourceLabel: 'Den PC' })).toBe(false);
            card.emitUpdate();

            expect(listener.mock.calls[0][0]).toMatchObject({ id: '1', availability: 'fromLink', sourceLabel: 'Den PC' });
        });
    });

    describe('availability props of the list', () => {
        test('are carried as they are: loading the details does not change them', () => {
            const card = createCard({ id: '1', title: 'Alpe du Zwift', hasVideo: true } as RouteInfo) as any;
            const getRouteAvailability = jest.fn();
            card.getVideoResolver = () => ({ getRouteAvailability });
            card.setAvailabilityProps({ availability: 'remote' });
            expect(card.getDisplayProperties()).toMatchObject({ availability: 'remote' });

            card.route.details = { video: { url: 'x' }, points: [{}] };
            expect(card.getDisplayProperties()).toMatchObject({ availability: 'remote' });
            expect(getRouteAvailability).not.toHaveBeenCalled();
        });
    });

    describe('route shape', () => {

        test('a resident shape is surfaced on getDisplayProperties()', () => {
            const card = createCard({ id: '1', title: 'Alpe du Zwift' } as RouteInfo) as any;
            const shape = [{ routeDistance: 0, lat: 1, lng: 2 }];
            card.injected = { RouteShapeStore: { get: jest.fn().mockReturnValue(shape) } };

            expect((card.getDisplayProperties() as any).shape).toBe(shape);
        });

        test('no shape store resident yet leaves the field undefined', () => {
            const card = createCard({ id: '1', title: 'Alpe du Zwift' } as RouteInfo) as any;
            card.injected = { RouteShapeStore: { get: jest.fn().mockReturnValue(undefined) } };

            expect((card.getDisplayProperties() as any).shape).toBeUndefined();
        });

        test('deleting the route releases its stored shape too', async () => {
            const card = createCard({ id: '1', hasVideo: true } as RouteInfo) as any;
            const deleteShape = jest.fn().mockResolvedValue(undefined);
            card.getRepo = () => ({ delete: jest.fn().mockResolvedValue(undefined) });
            card.injected = { RouteShapeStore: { get: jest.fn(), delete: deleteShape } };

            await card.deleteRoute();

            expect(deleteShape).toHaveBeenCalledWith('1');
        });
    });
});

// stopDownload(true) used to delete `downloadObserver` without detaching the 'done'/'error'
// listeners registered on it in download() - a subsequent 'error' event from the underlying
// DownloadSession (plausible right after an abort) then fired onDownloadError() against the
// already-cleared reference and threw.
describe('RouteCard download/stopDownload race', () => {

    const createCard = (info: RouteInfo = {}) => new RouteCard(new Route(info));

    const mockRouteDownload = (observer: Observer) => ({
        download: jest.fn().mockReturnValue(observer),
        stopDownload: jest.fn(),
    });

    test('stopDownload(true) detaches the done/error listeners registered in download(), so a later event from the underlying session cannot reach onDownloadError/onDownloadCompleted', () => {
        const card = createCard({ id: '1', hasVideo: true, requiresDownload: true });
        const downloadObserver = new Observer();
        (card as any).getRouteDownload = () => mockRouteDownload(downloadObserver);
        const emitter = (downloadObserver as any).emitter;

        card.download();
        expect(emitter.listenerCount('done')).toBeGreaterThan(0);
        expect(emitter.listenerCount('error')).toBeGreaterThan(0);

        card.stopDownload(true);

        // the observer object itself survives (the DownloadSession may still hold a reference to
        // it) even though the card no longer does - its listeners must be gone, so a subsequent
        // 'error' emitted by the underlying session can't fire the now-stale onDownloadError
        expect(emitter.listenerCount('done')).toBe(0);
        expect(emitter.listenerCount('error')).toBe(0);
        expect((card as any).downloadObserver).toBeUndefined();
    });

    test('onDownloadError() does not throw when downloadObserver is already cleared (defensive backstop)', async () => {
        const card = createCard({ id: '1', hasVideo: true, requiresDownload: true });
        expect((card as any).downloadObserver).toBeUndefined();

        const logError = jest.fn();
        (card as any).logError = logError;

        await (card as any).onDownloadError(new Error('connection lost'));

        // before the fix, `this.downloadObserver.stop()` threw a TypeError that landed in the
        // method's own catch block and was logged via logError - that must no longer happen
        expect(logError).not.toHaveBeenCalled();
    });
});

describe('RouteCard.checkVideo', () => {

    const existsFile = jest.fn();
    const existsDir = jest.fn();
    const readdir = jest.fn();

    beforeEach(() => {
        existsFile.mockReset();
        existsDir.mockReset();
        readdir.mockReset();
        getBindings().fs = { existsFile, existsDir, readdir } as any;
        getBindings().path = nodePath as any;
    });

    const createCard = (info: RouteInfo) => new RouteCard(new Route(info));

    test('an AVI in a folder that does not exist (drive not connected) is reported as missing, without an error', async () => {
        existsDir.mockResolvedValue(false);
        existsFile.mockResolvedValue(false);
        const card = createCard({ hasVideo: true, videoUrl: 'video:///mnt/offline/videos/route.avi' });
        const logError = jest.spyOn(card as any, 'logError');

        const missing = await (card as any).checkVideo();

        expect(missing).toBe(true);
        expect(readdir).not.toHaveBeenCalled();
        expect(logError).not.toHaveBeenCalled();
    });

    test('an AVI in an existing folder is reported as missing if the file is gone, and the folder is searched for an MP4', async () => {
        existsDir.mockResolvedValue(true);
        existsFile.mockResolvedValue(false);
        readdir.mockResolvedValue(['other.mp4']);
        const card = createCard({ hasVideo: true, videoUrl: 'video:///mnt/nas/videos/route.avi' });

        const missing = await (card as any).checkVideo();

        expect(missing).toBe(true);
        expect(readdir).toHaveBeenCalledWith('/mnt/nas/videos');
    });
});

describe('RouteCard.convert', () => {

    const existsFile = jest.fn();
    const convert = jest.fn();

    beforeEach(() => {
        existsFile.mockReset();
        convert.mockReset();
        getBindings().fs = { existsFile } as any;
        getBindings().video = { convert } as any;
    });

    const createCard = (info: RouteInfo) => new RouteCard(new Route(info));

    test('does not start the conversion of a video that is not there', async () => {
        existsFile.mockResolvedValue(false);
        const card = createCard({ hasVideo: true, videoUrl: 'video:///mnt/offline/videos/route.avi' });
        jest.spyOn(card as any, 'finishConversion').mockResolvedValue(undefined);

        const observer = card.convert();
        const onError = jest.fn();
        observer.on('error', onError);
        await new Promise(resolve => setTimeout(resolve, 10));

        expect(convert).not.toHaveBeenCalled();
        expect(onError).toHaveBeenCalledWith(expect.objectContaining({ message: 'video file not found' }));
    });

    test('starts the conversion of a video that is there', async () => {
        existsFile.mockResolvedValue(true);
        convert.mockResolvedValue(new Observer());
        const card = createCard({ hasVideo: true, videoUrl: 'video:///mnt/nas/videos/route.avi' });

        card.convert();
        await new Promise(resolve => setTimeout(resolve, 10));

        expect(convert).toHaveBeenCalledWith('video:///mnt/nas/videos/route.avi', { enforceSlow: true });
    });
});

describe('RouteCard for routes shared by a computer', () => {
    const info: RouteInfo = { id: 'h', isLocal: true, hasVideo: true, linkShared: true } as RouteInfo
    const createCard = (details?: unknown, extra: Partial<RouteInfo> = {}) => {
        const card = new RouteCard(new Route({ ...info, ...extra }))
        if (details)
            card.getData().details = details as never
        return card
    }
    let getRouteAvailability: jest.Mock

    beforeEach(() => {
        getRouteAvailability = jest.fn().mockReturnValue({ canStart: true, availability: 'fromLink', sourceLabel: 'Den PC' })
        Inject('VideoResolver', { getRouteAvailability })
        Inject('OnlineStatusMonitoring', { onlineStatus: true })
    })
    afterEach(() => {
        Inject('VideoResolver', null)
        Inject('OnlineStatusMonitoring', null)
    })

    test('canStart follows the availability, which knows whether the details are on this device', () => {
        expect(createCard().canStart({ isOnline: false } as never)).toBe(true)
        expect(getRouteAvailability).toHaveBeenLastCalledWith(expect.objectContaining({ id: 'h' }), expect.objectContaining({ hasDetails: false }))

        getRouteAvailability.mockReturnValue({ canStart: false, availability: 'unavailable', unavailableReason: 'linkUnreachable' })
        expect(createCard({ points: [] }).canStart({ isOnline: true } as never)).toBe(false)
        expect(getRouteAvailability).toHaveBeenLastCalledWith(expect.anything(), expect.objectContaining({ hasDetails: true }))
    })

    test('openSettings does not call the route "video missing" because the address comes from the computer', () => {
        const props = createCard().openSettings()
        expect(props.canStart).toBe(true)
        expect(props.videoMissing).toBeFalsy()
    })

    test('without a local copy there is no delete, with one there is', () => {
        const card = createCard()
        card.enableDelete(true)
        expect(card.canDelete()).toBe(false)
        expect(card.getDisplayProperties().canDelete).toBe(false)

        const copy = createCard(undefined, { isDownloaded: true, videoUrl: 'file:///data/x.mp4' })
        copy.enableDelete(true)
        expect(copy.hasLocalCopy()).toBe(true)
        expect(copy.canDelete()).toBe(true)
    })

    test('getAvailability reads the cached state through the resolver', () => {
        const links = new Map()
        createCard({ points: [] }).getAvailability(links)
        expect(getRouteAvailability).toHaveBeenCalledWith(expect.anything(), { hasDetails: true, links })
    })

    test('the user\'s own local routes keep their delete', () => {
        const own = new RouteCard(new Route({ id: 'o', isLocal: true, hasVideo: true } as RouteInfo))
        own.enableDelete(true)
        expect(own.canDelete()).toBe(true)
    })
})

describe('RouteCard: download completion without loaded route details', () => {

    const local = 'video:///docs/videos/a.mp4'
    const remote = 'https://videos.example.com/a.mp4'

    afterEach(() => { jest.restoreAllMocks() })

    // a card whose details are not loaded, as for a download that is recovered after an app restart
    const setup = (loaded?: any, info: Partial<RouteInfo> = {}) => {
        const card = new RouteCard(new Route({ id: 'r1', title: 'Menorca', hasVideo: true, videoUrl: remote, ...info } as RouteInfo)) as any
        const getRouteDetails = jest.fn().mockImplementation(async () => { card.route.details = loaded })
        const addCardAgain = jest.fn()
        jest.spyOn(RouteListModule, 'getRouteList').mockReturnValue({ logEvent: jest.fn(), getRouteDetails, addCardAgain } as any)
        const list = { getId: () => 'selected', remove: jest.fn() }
        card.list = list
        jest.spyOn(card, 'save').mockResolvedValue(undefined)
        jest.spyOn(card, 'updateRoute').mockImplementation(() => {})
        const logError = jest.spyOn(card, 'logError')
        return { card, list, getRouteDetails, addCardAgain, logError }
    }

    test('loads the details, stores the local file in them and moves the route', async () => {
        const { card, list, getRouteDetails, addCardAgain, logError } = setup({ video: { url: remote, file: 'a.mp4' } })

        await card.onDownloadCompleted(local)

        expect(getRouteDetails).toHaveBeenCalledWith('r1')
        expect(card.route.details.video).toEqual({ url: local, file: undefined })
        expect(card.route.description).toMatchObject({ videoUrl: local, originalVideoUrl: remote, downloadUrl: remote, isDownloaded: true })
        expect(list.remove).toHaveBeenCalled()
        expect(addCardAgain).toHaveBeenCalled()
        expect(logError).not.toHaveBeenCalled()
    })

    test.each([
        ['cannot be loaded', undefined],
        ['have no video', {}],
    ])('completes the download if the details %s', async (_name, loaded) => {
        const { card, list, logError } = setup(loaded)

        await card.onDownloadCompleted(local)

        expect(card.route.description.isDownloaded).toBe(true)
        expect(card.updateRoute).toHaveBeenCalled()
        expect(list.remove).toHaveBeenCalled()
        expect(logError).not.toHaveBeenCalled()
    })

    test.each([
        ['loaded details', { video: { url: local } }],
        ['details without a video', {}],
        ['no details', undefined],
    ])('resetDownload() works with %s', async (_name, loaded: any) => {
        const { card } = setup(loaded, { videoUrl: local, originalVideoUrl: remote, isDownloaded: true })

        await card.resetDownload()

        expect(card.route.description).toMatchObject({ videoUrl: remote, isDownloaded: false })
        expect(card.route.details?.video?.url).toBe(loaded?.video ? remote : undefined)
        expect(card.save).toHaveBeenCalled()
    })
})
