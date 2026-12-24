/*
 * Imports that several modules of this folder use. Haxe adds them to every
 * module here.
 *
 * Import no enum abstract here, neither by name nor with its whole module. Its
 * values come with it and hide components of the same name: with
 * `ButtonVariant.Link` in scope, the tag `<Link>` becomes the HTML `<link>`.
 */

import genes.react.Element;
import genes.react.React.useOptimistic;
import genes.react.React.useState;
import nextjs.server.ServerFunction;
import showcase.ui.Button.UiButton;
import showcase.ui.Input.UiInput;
import todoapp.actions.TodoActions;
import todoapp.domain.Todo;

using genes.js.ArrayCallbacks;
using nextjs.client.ClientComponent;
