(class_declaration "interface" name: (_) @name) @definition.interface
(class_declaration (modifiers (class_modifier) @local.reference) name: (_) @name (#eq? @local.reference "enum")) @definition.enum
(class_declaration name: (_) @name) @definition.class
(object_declaration name: (_) @name) @definition.class
(companion_object name: (identifier) @name) @definition.class
(companion_object !name "companion" @name) @definition.class
(enum_entry (identifier) @name) @definition.field
(function_declaration name: (_) @name) @definition.function
(source_file (property_declaration (variable_declaration (identifier) @name)) @definition.property)
(class_body (property_declaration (variable_declaration (identifier) @name)) @definition.field)
(class_parameter ["val" "var"] (identifier) @name) @definition.field
(type_alias type: (_) @name) @definition.type
