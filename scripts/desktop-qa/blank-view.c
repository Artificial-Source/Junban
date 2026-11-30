/* Measurement reference only. No Tauri, Junban, Python, HTTP owner or renderer bundle. */
#include <gtk/gtk.h>
#include <webkit2/webkit2.h>

int main(int argc, char **argv) {
    gtk_init(&argc, &argv);
    GtkWidget *window = gtk_window_new(GTK_WINDOW_TOPLEVEL);
    gtk_window_set_title(GTK_WINDOW(window), "WebKit floor reference");
    gtk_window_set_default_size(GTK_WINDOW(window), 1200, 800);
    WebKitWebView *view = WEBKIT_WEB_VIEW(webkit_web_view_new());
    WebKitSettings *settings = webkit_web_view_get_settings(view);
    webkit_settings_set_user_agent(settings, "JunbanDesktop");
    webkit_settings_set_enable_media_stream(settings, TRUE);
    gtk_container_add(GTK_CONTAINER(window), GTK_WIDGET(view));
    g_signal_connect(window, "destroy", G_CALLBACK(gtk_main_quit), NULL);
    webkit_web_view_load_html(view, "<!doctype html><html lang=en><title>Reference</title><h1>Reference ready</h1></html>", "http://127.0.0.1/");
    gtk_widget_show_all(window);
    gtk_main();
    return 0;
}
