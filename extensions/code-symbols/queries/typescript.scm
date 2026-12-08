(type_alias_declaration name: (_) @name) @definition.type
(internal_module name: (_) @name) @definition.namespace
(enum_declaration name: (_) @name) @definition.enum
(enum_body name: (_) @name @definition.field)
(enum_assignment name: (_) @name) @definition.field
(property_signature name: (_) @name) @definition.field
(public_field_definition name: (_) @name) @definition.field
