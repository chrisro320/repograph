(struct_item name: (_) @name) @definition.struct
(union_item name: (_) @name) @definition.union
(enum_item name: (_) @name) @definition.enum
(enum_variant name: (_) @name) @definition.field
(type_item name: (_) @name) @definition.type
(associated_type name: (_) @name) @definition.type
(trait_item name: (_) @name) @definition.trait
(impl_item type: (generic_type type: (_) @name)) @definition.receiver
(impl_item type: [(type_identifier) @name (scoped_type_identifier name: (_) @name)]) @definition.receiver
(function_item name: (_) @name) @definition.function
(function_signature_item name: (_) @name) @definition.function
(field_declaration name: (_) @name) @definition.field
(const_item name: (_) @name) @definition.const
(static_item name: (_) @name) @definition.static
