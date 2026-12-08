(_ [(start_tag (attribute (attribute_name) @local.reference [(quoted_attribute_value (attribute_value) @name) (attribute_value) @name]))
    (self_closing_tag (attribute (attribute_name) @local.reference [(quoted_attribute_value (attribute_value) @name) (attribute_value) @name]))]
   (#eq? @local.reference "id")) @definition.element
