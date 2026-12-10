package route_href_fixture;

import genes.ts.Undefinable;
import nextjs.route.RouteHandlerHref;
import nextjs.route.RouteHref;
import nextjs.route.RouteHrefWithQuery;
import route_href_fixture.routes.AboutRoute;
import route_href_fixture.routes.AboutRoute.AboutPattern;
import route_href_fixture.routes.ArchiveRoute;
import route_href_fixture.routes.ArchiveRoute.ArchivePattern;
import route_href_fixture.routes.ArchiveParams;
import route_href_fixture.routes.DocsRoute;
import route_href_fixture.routes.DocsRoute.DocsPattern;
import route_href_fixture.routes.MemberRoute;
import route_href_fixture.routes.MemberRoute.MemberPattern;
import route_href_fixture.routes.NoteRoute;
import route_href_fixture.routes.NoteRoute.NotePattern;
import route_href_fixture.routes.NoteRoute.NoteTitle;
import route_href_fixture.routes.OrderRoute;
import route_href_fixture.routes.OrderRoute.NumericId;
import route_href_fixture.routes.OrderRoute.OrderPattern;
import route_href_fixture.routes.RootRoute;
import route_href_fixture.routes.RootRoute.RootPattern;
import route_href_fixture.routes.SearchRoute;
import route_href_fixture.routes.SearchRoute.PageNumber;
import route_href_fixture.routes.SearchRoute.SearchPattern;
import route_href_fixture.routes.SearchRoute.SearchScope;
import route_href_fixture.routes.SparseRoute;
import route_href_fixture.routes.SparseRoute.SparsePattern;
import route_href_fixture.routes.TodoApiRoute;
import route_href_fixture.routes.TodoApiRoute.TodoApiPattern;
import route_href_fixture.routes.TodoRoute;
import route_href_fixture.routes.TodoRoute.TodoPattern;

/** Retains call-site expansions for runtime and Next Route<T> parity evidence. */
@:keep
class RuntimeConsumer {
	public static function root():RouteHref<RootPattern> {
		return RootRoute.href();
	}

	public static function about():RouteHref<AboutPattern> {
		return AboutRoute.href();
	}

	public static function todo(id:String):RouteHref<TodoPattern> {
		return TodoRoute.href({id: id});
	}

	public static function order(id:Int):RouteHref<OrderPattern> {
		return OrderRoute.href({id: new NumericId(id)});
	}

	public static function member(teamId:String, memberId:String):RouteHref<MemberPattern> {
		return MemberRoute.href({teamId: teamId, memberId: memberId});
	}

	public static function docs(slug:Array<String>):RouteHref<DocsPattern> {
		return DocsRoute.href({slug: slug});
	}

	public static function archiveAbsent():RouteHref<ArchivePattern> {
		final slug:Undefinable<Array<String>> = Undefinable.absent();
		final params:ArchiveParams = {slug: slug};
		return ArchiveRoute.href(params);
	}

	public static function archive(slug:Array<String>):RouteHref<ArchivePattern> {
		final params:ArchiveParams = {slug: slug};
		return ArchiveRoute.href(params);
	}

	public static function search(term:String, page:Int, exact:Bool, scope:String, tags:Array<String>):RouteHrefWithQuery<SearchPattern> {
		final typedScope:SearchScope = scope;
		final optionalScope:Undefinable<SearchScope> = typedScope;
		return SearchRoute.hrefWithQuery({section: "products"}, {
			term: term,
			page: new PageNumber(page),
			exact: exact,
			scope: optionalScope,
			tags: tags
		});
	}

	public static function searchWithoutOptional(term:String):RouteHrefWithQuery<SearchPattern> {
		final scope:Undefinable<SearchScope> = Undefinable.absent();
		return SearchRoute.hrefWithQuery({section: "all items"}, {
			term: term,
			page: new PageNumber(1),
			exact: false,
			scope: scope,
			tags: []
		});
	}

	public static function sparse():RouteHrefWithQuery<SparsePattern> {
		final scope:Undefinable<String> = Undefinable.absent();
		return SparseRoute.hrefWithQuery({scope: scope, tags: []});
	}

	public static function searchSection(section:String):RouteHrefWithQuery<SearchPattern> {
		final scope:Undefinable<SearchScope> = Undefinable.absent();
		return SearchRoute.hrefWithQuery({section: section}, {
			term: "haxe",
			page: new PageNumber(1),
			exact: false,
			scope: scope,
			tags: []
		});
	}

	public static function note(title:String):RouteHref<NotePattern> {
		return NoteRoute.href({title: new NoteTitle(title)});
	}

	public static function todoApi(id:String):RouteHandlerHref<TodoApiPattern> {
		return TodoApiRoute.href({id: id});
	}

	/** Three dots are an ordinary segment, so this literal compiles. */
	public static function literalDots():RouteHref<TodoPattern> {
		return TodoRoute.href({id: "..."});
	}

	/** The local starts empty and is assigned again, so only the runtime check can judge it. */
	public static function reassigned(suffix:String):RouteHref<TodoPattern> {
		var id = "";
		id = suffix;
		return TodoRoute.href({id: id});
	}

	/** Any code can assign a `static var` again, so only the runtime check can judge it. */
	static var fallbackId = "";

	public static function staticVar(id:String):RouteHref<TodoPattern> {
		fallbackId = id;
		return TodoRoute.href({id: fallbackId});
	}

	public static function todoOrNull(id:String):Null<RouteHref<TodoPattern>> {
		return TodoRoute.hrefOrNull({id: id});
	}

	public static function memberOrNull(teamId:String, memberId:String):Null<RouteHref<MemberPattern>> {
		return MemberRoute.hrefOrNull({teamId: teamId, memberId: memberId});
	}

	public static function docsOrNull(slug:Array<String>):Null<RouteHref<DocsPattern>> {
		return DocsRoute.hrefOrNull({slug: slug});
	}

	public static function archiveAbsentOrNull():Null<RouteHref<ArchivePattern>> {
		final slug:Undefinable<Array<String>> = Undefinable.absent();
		final params:ArchiveParams = {slug: slug};
		return ArchiveRoute.hrefOrNull(params);
	}

	public static function archiveOrNull(slug:Array<String>):Null<RouteHref<ArchivePattern>> {
		final params:ArchiveParams = {slug: slug};
		return ArchiveRoute.hrefOrNull(params);
	}

	public static function noteOrNull(title:String):Null<RouteHref<NotePattern>> {
		return NoteRoute.hrefOrNull({title: new NoteTitle(title)});
	}

	public static function todoApiOrNull(id:String):Null<RouteHandlerHref<TodoApiPattern>> {
		return TodoApiRoute.hrefOrNull({id: id});
	}
}
