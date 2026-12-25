/*
 * Imports that several modules of this folder use. Haxe adds them to every
 * module here. As in `client/import.hx`, import no enum abstract here: its
 * values can hide a component of the same name.
 */

import genes.js.Async.await;
import genes.react.Element;
import js.lib.Promise;
import nextjs.app.PageProps;
import nextjs.app.SegmentConfig;
import nextjs.raw.Server;
import nextjs.raw.components.Link;
import nextjs.raw.metadata.Metadata;
import nextjs.route.NoParams;
import nextjs.route.SearchParams;

using nextjs.client.ClientComponent;
