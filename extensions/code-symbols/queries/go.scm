(package_clause (package_identifier) @name) @definition.filemodule
(method_declaration receiver: (parameter_list (parameter_declaration type: (pointer_type (type_identifier) @name)))) @definition.receiver
(method_declaration receiver: (parameter_list (parameter_declaration type: (type_identifier) @name))) @definition.receiver
(method_declaration receiver: (parameter_list (parameter_declaration type: (generic_type type: (_) @name)))) @definition.receiver
(method_declaration receiver: (parameter_list (parameter_declaration type: (pointer_type (generic_type type: (_) @name))))) @definition.receiver
(type_spec name: (_) @name type: (struct_type)) @definition.struct
(type_spec name: (_) @name type: (interface_type)) @definition.interface
(type_alias name: (_) @name) @definition.type
(field_declaration name: (_) @name) @definition.field
(method_elem name: (_) @name) @definition.method
(source_file (const_declaration (const_spec name: (_) @name) @definition.const))
(source_file (var_declaration (var_spec name: (_) @name) @definition.static))
(source_file (var_declaration (var_spec_list (var_spec name: (_) @name) @definition.static)))
