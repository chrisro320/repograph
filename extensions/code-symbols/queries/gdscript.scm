(class_name_statement name: (_) @name) @definition.fileclass
(class_definition name: (_) @name) @definition.class
(function_definition name: (_) @name) @definition.method
(constructor_definition "_init" @name) @definition.method
(signal_statement name: (_) @name) @definition.signal
(enum_definition name: (_) @name) @definition.enum
(enumerator left: (_) @name) @definition.field
[(source (const_statement name: (_) @name) @definition.const) (class_body (const_statement name: (_) @name) @definition.const)]
(source [(variable_statement name: (_) @name) (export_variable_statement name: (_) @name) (onready_variable_statement name: (_) @name)] @definition.field)
(class_body (variable_statement name: (_) @name) @definition.field)
