"""Finder layout in points. dmgbuild combines the two PNGs for Retina."""
files = ["dist/MailAI.app"]
symlinks = {"Applications": "/Applications"}
window_rect = ((160, 120), (720, 540))
background = "scripts/dmg/background.png"
icon_locations = {"MailAI.app": (185, 225), "Applications": (535, 225)}
icon_size = 108
text_size = 14
default_view = "icon-view"
show_toolbar = False
show_status_bar = False
show_pathbar = False
show_sidebar = False
format = "UDZO"
