extends Label

@export_dir var pack_dir := "res://terrain/"

func _ready() -> void:
	text = FileAccess.get_file_as_string(pack_dir.path_join("manifest.json"))
